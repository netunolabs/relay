import { DurableObject } from "cloudflare:workers"
import { KICK_HOLD_MS } from "@netunolabs/relay-contract"
import { configOf } from "../config.ts"
import type { Env } from "../env.ts"
import { AGE, type RoomLimits } from "../limits.ts"
import { Alarms } from "../room/alarms.ts"
import { Kicks } from "../room/kicks.ts"
import { Meta, type Migration } from "../room/meta.ts"

const HOUR = 3_600_000
/** The longest time the API shows an agent in a room, without a connection. */
const MAX_SHOWN_MS = HOUR
/** How late Cloudflare says an alarm can be. */
const LATE_MS = 60_000
// Without it, each time they enter would rewrite the room's row. With it, that is once an hour at
// most.
const SPARE_MS = HOUR

const PERSON_MIGRATIONS: readonly Migration[] = [
  (sql) => {
    new Kicks(sql).create()
    sql.exec(
      "CREATE TABLE rooms (room TEXT PRIMARY KEY, until INTEGER NOT NULL) WITHOUT ROWID",
    )
  },
]

/**
 * How long whoever enters can have something in the room. What they ask at the last moment
 * still waits for the agent's answer in progress, then lasts another.
 */
function stayMs({ maxAgeMs, sweepMs, turnMaxMs }: RoomLimits): number {
  const here = Math.max(maxAgeMs * AGE.most, MAX_SHOWN_MS)
  return here + sweepMs + LATE_MS + 2 * turnMaxMs
}

/**
 * Where someone may be, and when they were last kicked. One object per name, `user:<id>` or
 * `agent:<id>`, that only the Worker calls.
 */
export class Person extends DurableObject<Env> {
  private readonly sql: SqlStorage
  private readonly meta: Meta
  private readonly kicks: Kicks
  private readonly alarms: Alarms
  /** Whether the tables exist. */
  private ready = false

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql } = ctx.storage
    this.sql = sql
    this.meta = new Meta(sql)
    this.kicks = new Kicks(sql)
    this.alarms = new Alarms(ctx.storage)
    void ctx.blockConcurrencyWhile(async () => {
      await this.alarms.restore()
      if (this.meta.exists) this.prepare()
    })
  }

  private prepare() {
    if (this.ready) return
    this.ctx.storage.transactionSync(() =>
      this.meta.migrate({ person: PERSON_MIGRATIONS }),
    )
    this.ready = true
  }

  /**
   * Records the room, and returns whether they may go. Refusing and recording are one step:
   * either the kick already got here, or it takes this room.
   */
  enter(room: string, names: string[], iat: number): boolean {
    if (this.ready && this.kicks.isKicked(names, iat)) return false
    const until = Date.now() + stayMs(configOf(this.env).limits)
    if (this.untilIn(room) < until) this.expect(room, until + SPARE_MS)
    return true
  }

  /**
   * Kicks these names, all of the same person or agent, and returns the rooms to tell, the most
   * recent first.
   */
  kick(who: string[], at: number): string[] {
    this.prepare()
    this.kicks.kick(who, at)
    this.alarms.schedule(at + KICK_HOLD_MS)
    const open = "SELECT room FROM rooms WHERE until > ? ORDER BY until DESC"
    return this.sql
      .exec<{ room: string }>(open, Date.now())
      .toArray()
      .map(({ room }) => room)
  }

  private untilIn(room: string): number {
    if (!this.ready) return 0
    const found = "SELECT until FROM rooms WHERE room = ?"
    const [row] = this.sql.exec<{ until: number }>(found, room).toArray()
    return row?.until ?? 0
  }

  private expect(room: string, until: number) {
    this.prepare()
    this.sql.exec(
      "INSERT INTO rooms (room, until) VALUES (?, ?) ON CONFLICT (room) DO UPDATE SET until = excluded.until",
      room,
      until,
    )
    this.alarms.schedule(until)
  }

  /** When nothing will be left. */
  private emptyAt(): number {
    const { until } = this.sql
      .exec<{ until: number | null }>("SELECT max(until) AS until FROM rooms")
      .one()
    return Math.max(this.kicks.kicksHeldUntil(), until ?? 0)
  }

  override async alarm(ring?: AlarmInvocationInfo) {
    this.alarms.fired(ring?.scheduledTime)
    if (!this.ready) return
    const now = Date.now()
    this.kicks.prune(now)
    this.sql.exec("DELETE FROM rooms WHERE until <= ?", now)
    const at = this.emptyAt()
    if (at > now) return this.alarms.schedule(at)
    this.ready = false
    this.alarms.forget()
    await this.ctx.storage.deleteAll()
  }
}
