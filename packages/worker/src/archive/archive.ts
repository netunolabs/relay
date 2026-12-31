import { DurableObject } from "cloudflare:workers"
import {
  type Block,
  type BlockState,
  conversationBlock,
  DOC,
  type Gone,
  judge,
  type LogEntry,
  type Snapshot,
  type SnapshotAnswer,
  type SyncAnswer,
  type SyncBatch,
} from "@netunolabs/relay-contract"
import { configOf } from "../config.ts"
import type { Env } from "../env.ts"
import { Alarms } from "../room/alarms.ts"
import { Meta } from "../room/meta.ts"
import { isTest, retentionOf, stubOf } from "../rooms.ts"
import { Telemetry } from "../telemetry.ts"
import { Lines } from "./lines.ts"
import { Pieces } from "./pieces.ts"
import { ARCHIVE_MIGRATIONS } from "./schema.ts"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** How much of a cold conversation comes back. */
const HISTORY = { rows: 50, chars: 2_000_000 }
// The whole answer has to fit in one call between objects, which carries up to 32 MB.
const PAGE = { rows: 50, chars: 8_000_000 }
/** How long someone can still repeat a message that stayed in their browser. */
const REPEATABLE_MS = 30 * DAY
// The room writes one row per id when it comes back, and the whole list would not fit in one call.
const MAX_REPEATABLE = 10_000
// Stamping the time of the last write on every write would cost one more row per delivery.
const STAMP_MS = HOUR
// An archive nobody uses again only learns here that the retention changed.
const LOOK_MS = 30 * DAY
// Pruning takes the entry and leaves its number: when it is repeated, there is nothing to compare
// it with.
const PRUNED = { at: -1, actor: "" }

/** Everything there is about a block. For tests: the room never reads this much at once. */
export interface Inside extends Omit<BlockState, "entries" | "ids"> {
  /** The ones pruning has not taken yet. */
  rows: LogEntry[]
  agents: string[]
  /** When it, or the whole room, was deleted. */
  gone: Gone | null
}

/**
 * A room kept right here, without a database. It has the room's name, and only the room and the
 * Worker call it.
 */
export class Archive extends DurableObject<Env> {
  private readonly sql: SqlStorage
  private readonly meta: Meta
  private readonly lines: Lines
  private readonly pieces: Pieces
  private readonly alarms: Alarms
  private readonly telemetry: Telemetry
  /** Whether the tables exist. */
  private ready = false
  /** How many times it was used since it woke. */
  private uses = 0

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql } = ctx.storage
    this.sql = sql
    this.meta = new Meta(sql)
    this.lines = new Lines(sql)
    this.pieces = new Pieces(sql)
    this.alarms = new Alarms(ctx.storage)
    this.telemetry = new Telemetry(env, () => this.room)
    void ctx.blockConcurrencyWhile(async () => {
      await this.alarms.restore()
      if (this.meta.exists) this.prepare()
    })
  }

  private get room(): string {
    return this.ctx.id.name ?? ""
  }

  private prepare() {
    if (this.ready) return
    this.ctx.storage.transactionSync(() =>
      this.meta.migrate({ archive: ARCHIVE_MIGRATIONS }),
    )
    this.ready = true
  }

  /**
   * What the room needs to come back. What nobody used comes back empty, and `null` only means
   * deleted.
   */
  state(block: Block): BlockState | null {
    this.uses++
    if (!this.ready)
      return { last: 0, snapshot: null, entries: [], clients: [] }
    this.watch()
    if (this.goneOf(block)) return null
    const last = this.lastOf(block)
    const clients = this.lines.clients(block)
    if (block === DOC) {
      const snapshot = this.pieces.read()
      const entries = this.lines.after(DOC, snapshot?.upto ?? 0)
      return { last, snapshot, entries, clients }
    }
    const entries = this.lines.newest(block, HISTORY)
    const since = Date.now() - REPEATABLE_MS
    const before = entries[0]?.seq ?? 0
    const ids = this.lines.ids(block, before, since, MAX_REPEATABLE)
    const agents = this.agentsOf(block)
    return { last, snapshot: null, entries, clients, ids, agents }
  }

  sync(batch: SyncBatch): SyncAnswer {
    return this.write(() => {
      const { block, entries } = batch
      const gone = this.goneOf(block)
      if (gone) return gone
      const last = this.lastOf(block)
      const known = (seq: number) => this.lines.find(block, seq) ?? PRUNED
      const answer = judge(batch, last, known)
      if (answer.outcome !== "stored") return answer
      for (const entry of entries)
        if (entry.seq > last) this.lines.insert(block, entry)
      return answer
    })
  }

  /** `null` means "not yet": the snapshot counts on entries that have not arrived here. */
  snapshot(snapshot: Snapshot): SnapshotAnswer | null {
    return this.write(() => {
      const gone = this.goneOf(DOC)
      if (gone) return gone
      const { upto } = snapshot
      if (upto > this.lastOf(DOC)) return null
      if (upto > this.pieces.upto) {
        this.pieces.save(snapshot)
        this.lines.prune(DOC, upto)
      }
      return { outcome: "stored" }
    })
  }

  setAgents(conversation: string, agents: string[]) {
    this.write(() => {
      const block = conversationBlock(conversation)
      if (this.goneOf(block)) return
      this.sql.exec(
        "INSERT INTO blocks (block, agents) VALUES (?, ?) ON CONFLICT (block) DO UPDATE SET agents = excluded.agents",
        block,
        JSON.stringify(agents),
      )
    })
  }

  /** The last messages before a number, in order. Fewer than asked does not mean the end. */
  messages(conversation: string, before?: number, max = PAGE.rows): LogEntry[] {
    this.uses++
    if (!this.ready) return []
    this.watch()
    const most = { ...PAGE, rows: max }
    return this.lines.messages(conversationBlock(conversation), most, before)
  }

  /** Forever. When repeated, the first time stays. */
  erase(at: number, block?: Block) {
    this.write(() => {
      if (block) return this.eraseBlock(block, at)
      this.clear()
      this.sql.exec("DELETE FROM blocks")
      if (this.erasedAt === null) this.meta.set("erased", at)
    })
  }

  private eraseBlock(block: Block, at: number) {
    this.lines.clear(block)
    if (block === DOC) this.pieces.clear()
    this.sql.exec(
      "INSERT INTO blocks (block, erased_at) VALUES (?, ?) ON CONFLICT (block) DO UPDATE SET agents = '[]', erased_at = coalesce(erased_at, excluded.erased_at)",
      block,
      at,
    )
  }

  inspect(block: Block): Inside {
    if (!this.ready)
      return {
        ...{ last: 0, rows: [], snapshot: null, clients: [], agents: [] },
        gone: null,
      }
    return {
      last: this.lastOf(block),
      rows: this.lines.after(block, 0),
      snapshot: block === DOC ? this.pieces.read() : null,
      clients: this.lines.clients(block),
      agents: this.agentsOf(block),
      gone: this.goneOf(block),
    }
  }

  // An error in the middle of a write must not leave half of it.
  private write<T>(work: () => T): T {
    this.uses++
    this.prepare()
    const done = this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      if (now - this.meta.get("wrote", 0) >= STAMP_MS)
        this.meta.set("wrote", now)
      return work()
    })
    this.watch()
    return done
  }

  private get erasedAt(): number | null {
    return this.meta.get<number | null>("erased", null)
  }

  private goneOf(block: Block): Gone | null {
    const all = this.erasedAt
    if (all !== null) return { outcome: "gone", at: all, room: true }
    const found = "SELECT erased_at FROM blocks WHERE block = ?"
    const [row] = this.sql
      .exec<{ erased_at: number | null }>(found, block)
      .toArray()
    const at = row?.erased_at ?? null
    return at === null ? null : { outcome: "gone", at }
  }

  private agentsOf(block: Block): string[] {
    const found = "SELECT agents FROM blocks WHERE block = ?"
    const [row] = this.sql.exec<{ agents: string }>(found, block).toArray()
    return row ? (JSON.parse(row.agents) as string[]) : []
  }

  private lastOf(block: Block): number {
    const upto = block === DOC ? this.pieces.upto : 0
    return Math.max(upto, this.lines.last(block))
  }

  private clear() {
    for (const table of ["lines", "clients", "snapshot"])
      this.sql.exec(`DELETE FROM ${table}`)
  }

  private get dueAt(): number {
    const retention = retentionOf(configOf(this.env), this.room)
    if (retention === null) return Number.POSITIVE_INFINITY
    // The stamped time can be older than the last write, and expiring early would lose data.
    return this.meta.get("wrote", 0) + STAMP_MS + retention
  }

  // Only on use: if its own alarm is what wakes it, rescheduling before it fires would cancel it.
  private watch() {
    const now = Date.now()
    const { dueAt } = this
    const at = dueAt > now ? dueAt : now + DAY
    this.alarms.schedule(Math.min(at, now + LOOK_MS))
  }

  // An alarm that throws is retried only 6 times: this one catches its own error and reschedules
  // itself.
  override async alarm(ring?: AlarmInvocationInfo) {
    this.alarms.fired(ring?.scheduledTime)
    if (!this.ready) return
    try {
      if (this.dueAt <= Date.now() && (await this.isUnused()))
        return await this.expire()
    } catch (e) {
      this.telemetry.unanswered("archive-failed", e)
    }
    this.watch()
  }

  // Emptying it would stop a hot room. A use that arrives while the room answers also holds it: the
  // room may be hot by now.
  private async isUnused(): Promise<boolean> {
    const { uses, room, env, ctx } = this
    // Without the name, another room would answer, and a cold one.
    if (!room) return false
    const isCold = await stubOf(env, env.ROOM, room, ctx.id).isCold()
    return isCold && uses === this.uses
  }

  private async expire() {
    this.telemetry.info("archive-expired")
    // What was deleted stays deleted. A test room does not come back, and leaves nothing.
    if (!isTest(this.room) && this.hasMarks())
      return this.ctx.storage.transactionSync(() => {
        this.clear()
        this.sql.exec("DELETE FROM blocks WHERE erased_at IS NULL")
      })
    this.ready = false
    this.alarms.forget()
    await this.ctx.storage.deleteAll()
  }

  private hasMarks(): boolean {
    const marked = "SELECT 1 FROM blocks WHERE erased_at IS NOT NULL LIMIT 1"
    return this.erasedAt !== null || this.sql.exec(marked).toArray().length > 0
  }
}
