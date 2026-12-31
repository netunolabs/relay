import {
  type BlockState,
  DOC,
  type Gone,
  type Identity,
  type Block as Name,
  type Opening,
} from "@netunolabs/relay-contract"
import type { RoomLimits } from "../limits.ts"
import { causeOf, type Measure, type Telemetry } from "../telemetry.ts"
import { type Upstream, UpstreamError } from "../upstream/index.ts"
import type { Badge } from "./door.ts"
import type { Shown } from "./guests.ts"
import { type Author, createLog, Log } from "./log.ts"
import type { Meta, Migration, Notes } from "./meta.ts"
import { Outbox } from "./outbox.ts"
import type { Queue } from "./queue.ts"

const HOLD_MS = 1_000

export const BLOCK_MIGRATIONS: readonly Migration[] = [
  (sql) => {
    sql.exec("CREATE TABLE blocks (n INTEGER PRIMARY KEY, name TEXT NOT NULL)")
    createLog(sql)
  },
]

/** The upstream says that the block does not exist. Asking again would give the same answer. */
export class NotFound extends Error {}

/** The room, for one of its blocks. */
export interface BlockHost {
  readonly sql: SqlStorage
  readonly meta: Meta
  readonly telemetry: Telemetry
  /** The loads of the room: all at once, they would fill its memory. */
  readonly loads: Queue
  limits(): RoomLimits
  room(): string
  upstream(): Upstream
  sockets(): WebSocket[]
  who(ws: WebSocket): Badge | null
  remember(ws: WebSocket, who: Badge): void
  send(ws: WebSocket, who: Badge, frame: string | Uint8Array): void
  tell(
    some: ReadonlyMap<WebSocket, string>,
    frame: string | Uint8Array,
    except?: WebSocket,
  ): void
  drop(ws: WebSocket, code: number, reason: string): void
  /**
   * Does something for a connection that is still here. If it fails, only that connection
   * leaves.
   */
  guard(ws: WebSocket, work: () => void): void
  /**
   * Charges a person for what arrived on their behalf through the API. Returns whether they had
   * the balance.
   */
  charge(person: string, bytes: number): boolean
  /** Charges the work they caused, as if it were bytes, even without a balance. */
  owe(person: string, work: number): void
  /** Whether the API read the permission of these names too early. */
  isStale(who: Identity, iat: number): "expired" | "revoked" | null
  /** An agent has written through the API, and shows in the room for this long. */
  wrote(agent: Shown, ms: number): void
  /** Whether what the whole room wrote today, plus these bytes, goes over the limit of the day. */
  dayIsFull(bytes: number): boolean
  /** How much of the limit of the day is used, from 0 to 1. */
  dayShare(): number
  /** Whether a block already left the room today, and left in it the count of what it wrote. */
  hasCarried(): boolean
  /**
   * Opens the answers that can start now, and tells what changed in the queue. `first` shows
   * what comes before them.
   */
  advance(first?: () => void): void
  transaction<T>(work: () => T): T
  /** There is something to do this long from now. */
  wakeIn(ms: number): void
  /** The API deleted this block, or the whole room. */
  gone(block: Name, gone: Gone): Promise<unknown>
}

/**
 * A part of the room that numbers its own entries, delivers them to the API and comes back from
 * there. One that stops does not hold back the others.
 */
export abstract class Block {
  readonly name: Name
  readonly n: number
  /** False after it leaves the room: whoever was waiting for an answer writes nothing more. */
  alive = true
  loaded = false
  readonly outbox: Outbox
  /** How long it lasts after the last person leaves. */
  abstract readonly ttlMs: number
  protected readonly host: BlockHost
  protected readonly sql: SqlStorage
  protected readonly notes: Notes
  protected readonly log: Log
  /** How long it waits, in ms, to gather what is written. */
  protected readonly delay: number
  private readonly seats = new Map<WebSocket, string>()
  private readonly waiting = new Map<
    WebSocket,
    { opening: Opening | null; since: number }
  >()
  private loading: Promise<void> | null = null
  /** Someone arrived with the load already in flight. */
  private isShared = false
  private failure: { error: unknown; until: number } | null = null
  /** The last time someone wrote or left. */
  private lastAt = Date.now()
  private choreHeld = 0

  constructor(host: BlockHost, name: Name, n: number, delay: number) {
    const { sql, meta, telemetry } = host
    this.host = host
    this.name = name
    this.n = n
    this.delay = delay
    this.sql = sql
    this.notes = meta.of(n)
    this.log = new Log(sql, this.notes, n)
    this.outbox = new Outbox({
      limits: () => host.limits(),
      block: name,
      delay,
      log: this.log,
      notes: this.notes,
      upstream: () => host.upstream(),
      telemetry,
      host: {
        room: () => host.room(),
        alive: () => this.alive,
        gone: (gone) => host.gone(name, gone),
      },
    })
  }

  /** The exact state right now, for the API. */
  abstract state(): object
  /** A connection opened it, or opened it again. The badge has to remember that. */
  protected abstract entered(
    ws: WebSocket,
    who: Badge,
    opening: Opening | null,
  ): void
  protected abstract left(ws: WebSocket, who: Badge): void
  /** Keeps what the API returned. Runs in a transaction, with the block empty. */
  protected abstract import(state: BlockState): void
  /** Still in the transaction of the load, with the entries counted. */
  protected founded(): void {}
  /** It woke, or came back from the API, with the log in place. */
  protected restored(): void {}
  /** Drops what is only in memory. */
  protected forget(): void {}
  /** When there is something to tidy up besides delivering, or `null`. */
  protected choreAt(): number | null {
    return null
  }
  protected async chore(): Promise<void> {}
  /** Stops what these names had in progress up to this time. */
  cut(_names: Set<string>, _at: number): void {}
  /** The sweep of every minute. */
  sweep(): void {}
  /** Saves now what everyone sees and is only in memory. */
  flush(): void {}
  /** When that has to be saved, if there is anything. */
  get flushAt(): number | null {
    return null
  }
  /** Until when the room must not go cold, even empty and with everything delivered. */
  keptUntil(): number {
    return 0
  }
  /** There is something in progress, even with nobody connected. */
  get busy(): boolean {
    return this.loading !== null
  }

  /** It never had an entry. */
  get isEmpty(): boolean {
    return this.log.seq === 0
  }

  /** Nobody uses it or waits for it, and the API already has everything. */
  get isIdle(): boolean {
    const wanted = this.seats.size || this.waiting.size || this.busy
    return !wanted && !this.outbox.pending && this.flushAt === null
  }

  get idleSince(): number {
    return this.lastAt
  }

  get spentToday(): number {
    return this.log.spentToday()
  }

  // A block that did not open goes away at the next sweep: until then, it holds back whoever keeps
  // asking.
  get isDead(): boolean {
    return !this.loaded && !this.loading && !this.held
  }

  private get held(): boolean {
    return this.failure !== null && Date.now() < this.failure.until
  }

  /** Comes back from disk, when the room wakes. */
  wake() {
    this.restore()
    const { seq } = this.log
    const written = seq ? (this.log.oldestAfter(seq - 1) ?? 0) : 0
    this.lastAt = Math.max(written, this.notes.get("left", 0))
    this.loaded = true
    this.restored()
  }

  private restore() {
    this.outbox.restore(this.log.restore())
  }

  /** What is missing to use the block: nothing, or the state the API keeps. */
  async load(): Promise<void> {
    if (this.loaded) return
    if (this.loading) this.isShared = true
    else {
      if (this.held) throw this.failure?.error
      this.isShared = false
      this.loading = this.rebuild().finally(() => {
        this.loading = null
      })
      this.loading.catch((error) => {
        // What does not exist may be created right after, and whoever heard that it does not exist
        // does not ask again.
        if (error instanceof NotFound) return
        this.failure = { error, until: Date.now() + HOLD_MS }
      })
    }
    return this.loading
  }

  // Without the answer of the API the block does not open: empty by mistake, it would turn into a
  // real edit.
  private async rebuild(): Promise<void> {
    const { host, name } = this
    const began = Date.now()
    const measure = (measured: Measure) => {
      const ms = Date.now() - began
      host.telemetry.measure("load", { ...measured, ms, block: name })
    }
    let state: BlockState | null = null
    try {
      state = await host.loads.run(() => this.find(), name === DOC)
      this.accept(state)
      measure({ count: state.entries.length })
    } catch (e) {
      const error = causeOf(e)
      // A block that does not exist, or that was deleted in the middle of the load, is not our
      // error.
      const isWrong = this.alive && !(e instanceof NotFound)
      // With the state in hand, the answer did come, and the room could not use it.
      if (isWrong)
        measure({ outcome: state ? 200 : UpstreamError.of(e).outcome })
      const level = isWrong ? "error" : "info"
      host.telemetry[level]("load-failed", { block: name, error })
      throw e
    }
  }

  // For someone who arrived after the request, a `not_found` may be from before the block was
  // created.
  private async find(): Promise<BlockState> {
    try {
      return await this.askState()
    } catch (e) {
      if (!(e instanceof NotFound) || !this.isShared) throw e
      return this.askState()
    }
  }

  private async askState(): Promise<BlockState> {
    const state = await this.host.upstream().state(this.name)
    if (!state) throw new NotFound()
    return state
  }

  private accept(state: BlockState) {
    const { host, name, n } = this
    if (!this.alive) throw new Error("erased while loading")
    host.transaction(() => {
      this.sql.exec("INSERT INTO blocks (n, name) VALUES (?, ?)", n, name)
      this.notes.set("acked", state.last)
      // If it came back on the same day, what it wrote would count twice.
      const counted = JSON.stringify([0, 0, state.last])
      if (host.hasCarried()) this.notes.set("spent", counted)
      this.import(state)
      this.restore()
      this.founded()
    })
    this.loaded = true
    this.restored()
    host.wakeIn(host.limits().sweepMs)
  }

  /** Who opened it, with the id of each connection. */
  get members(): ReadonlyMap<WebSocket, string> {
    return this.seats
  }

  /** The room woke with this connection already inside. */
  seat(ws: WebSocket, { id }: Badge) {
    this.seats.set(ws, id)
  }

  /** This connection enters as soon as the block loads and the connection can receive it. */
  expect(ws: WebSocket, opening: Opening | null) {
    if (this.loading) this.isShared = true
    this.waiting.set(ws, { opening, since: Date.now() })
  }

  expects(ws: WebSocket): boolean {
    return this.waiting.has(ws)
  }

  get expected(): WebSocket[] {
    return [...this.waiting.keys()]
  }

  /** The ones that have been waiting since before this time. */
  expectedBefore(time: number): WebSocket[] {
    return this.expected.filter(
      (ws) => (this.waiting.get(ws)?.since ?? time) < time,
    )
  }

  join(ws: WebSocket, who: Badge) {
    const { opening = null } = this.waiting.get(ws) ?? {}
    this.waiting.delete(ws)
    // Whoever arrives counts everything they receive as saved.
    this.flush()
    this.seats.set(ws, who.id)
    this.entered(ws, who, opening)
  }

  leave(ws: WebSocket, who: Badge) {
    this.waiting.delete(ws)
    if (!this.seats.has(ws)) return
    // While it still listens: whoever leaves may not come back to send it again.
    this.flush()
    this.seats.delete(ws)
    this.left(ws, who)
    if (this.seats.size) return
    this.lastAt = Date.now()
    if (!this.isEmpty) this.notes.set("left", this.lastAt)
  }

  protected broadcast(frame: string | Uint8Array, except?: WebSocket) {
    this.host.tell(this.members, frame, except)
  }

  // The entry count in memory rolls back with the transaction: if not, the next entry would skip a
  // number, and the API would refuse the batch.
  protected atomically<T>(work: () => T): T {
    const back = this.log.mark()
    try {
      return this.host.transaction(work)
    } catch (e) {
      back()
      throw e
    }
  }

  protected append(
    kind: string,
    author: Author,
    data: Uint8Array | string,
    binds: number[] = [],
  ): number {
    const seq = this.log.append(kind, author, data, binds)
    this.lastAt = Date.now()
    this.host.wakeIn(this.delay)
    return seq
  }

  /** When it has something to do, or `null`. */
  nextAt(now: number): number | null {
    const chore = this.nextChore()
    const all = [
      this.flushAt,
      this.outbox.nextAt(),
      chore === null ? null : Math.max(chore, now + this.delay),
    ].filter((at) => at !== null)
    return all.length ? Math.min(...all) : null
  }

  private nextChore(): number | null {
    const at = this.choreAt()
    return at === null ? null : Math.max(at, this.choreHeld)
  }

  /** Since when its delivery or its chore has been waiting, or `Infinity`. */
  get dueAt(): number {
    const all = [this.outbox.nextAt(), this.nextChore()]
    return Math.min(...all.map((at) => at ?? Number.POSITIVE_INFINITY))
  }

  /** Delivers and tidies up what is already due. */
  async work() {
    try {
      if (this.outbox.isDue(Date.now())) await this.outbox.drain()
    } catch (e) {
      if (this.alive) this.outbox.failed(causeOf(e))
    }
    const at = this.alive ? this.nextChore() : null
    if (at === null || at > Date.now()) return
    const { limits, telemetry } = this.host
    let rest = this.delay
    // A chore that fails does not count as a failed delivery.
    try {
      await this.chore()
    } catch (e) {
      rest = limits().sweepMs
      telemetry.error("chore-failed", { block: this.name, error: causeOf(e) })
    }
    // A chore that is always due must not trap the room in a loop.
    this.choreHeld = Date.now() + rest
  }

  /** Leaves the room, and takes along what is in memory. */
  die() {
    this.alive = false
    this.loaded = false
    this.waiting.clear()
    this.seats.clear()
    this.forget()
  }

  /** Removes everything of its own from disk. */
  clear() {
    this.log.clear()
    this.host.meta.forget(this.n)
    this.sql.exec("DELETE FROM blocks WHERE n = ?", this.n)
  }

  info(): Record<string, unknown> {
    const { acked, pending, age, attempts, stopped } = this.outbox
    return {
      loaded: this.loaded,
      members: this.seats.size,
      seq: this.log.seq,
      acked,
      pending,
      age,
      attempts,
      stopped,
    }
  }
}
