import type { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"
import type { Engine } from "../local/engine.ts"

/** How long before its time the room leaves memory, so that its disk can change. */
const LEAD_MS = 350
/** Closer than this, the alarm could fire during the change, and the room would find its file locked. */
const CLOSE_MS = 50
const LOOK_MS = 20
/** How long to wait for the scheduler to notice that its time is wrong. */
const NOTICE_MS = 5_000
const NS = 1_000_000n

const pause = () => sleep(LOOK_MS, undefined, { ref: false })
const msOf = (at: bigint) => Number(at / NS)

// `folder.ts` already loaded it, and silenced the warning that Node 22 gives the first time.
const open = (file: string, readOnly: boolean): DatabaseSync =>
  new (process.getBuiltinModule("node:sqlite").DatabaseSync)(file, {
    ...{ readOnly, readBigInts: true, timeout: 1_000 },
  })

/** Does something while nobody talks to the room. */
export type Quiet = <T>(work: () => Promise<T>) => Promise<T>

/**
 * A room's alarm, changed from outside. Its time is on the room's disk and on the scheduler's,
 * which fires by its own and gives up if the room's is another.
 */
export class RoomAlarm {
  private readonly engine: Engine
  private readonly id: string
  private readonly quiet: Quiet

  constructor(engine: Engine, id: string, quiet: Quiet) {
    this.engine = engine
    this.id = id
    this.quiet = quiet
  }

  /** The scheduled time in ms, or null. */
  get at(): number | null {
    const at = this.stored()
    return at === null ? null : msOf(at)
  }

  /** Whether the scheduler will still fire it. If not, a time on the disk is a lost alarm. */
  get isScheduled(): boolean {
    return this.scheduled() !== null
  }

  /**
   * Makes the next alarm not fire, or fire `lateMs` late, without the room knowing. Returns the
   * time it had, or null if `signal` came first.
   */
  async skip(
    lateMs: number | null,
    signal: AbortSignal,
  ): Promise<number | null> {
    while (!signal.aborted) {
      const at = this.stored()
      const left = at === null ? Infinity : msOf(at) - Date.now()
      if (at === null || left < CLOSE_MS || left > LEAD_MS) {
        await pause()
        continue
      }
      const other = lateMs === null ? null : at + BigInt(lateMs) * NS
      if (await this.quiet(() => this.trick(at, other))) return msOf(at)
      await pause()
    }
    return null
  }

  /** Moves a scheduled alarm to now. It only fires when someone wakes the room. */
  async hurry(): Promise<"done" | "busy" | "changed"> {
    const at = this.stored()
    if (at === null) return "changed"
    return this.quiet(async () => {
      // In memory, the room would not read the new time.
      if ((await this.sleep()) === "busy") return "busy"
      return this.store(at, BigInt(Date.now()) * NS) ? "done" : "changed"
    })
  }

  /**
   * Changes the time on the disk while the scheduler fires, and puts it back. Fails if the alarm
   * fired or is about to, or if the room is busy or set another one.
   */
  private async trick(at: bigint, other: bigint | null): Promise<boolean> {
    if ((await this.sleep()) === "busy") return false
    if (msOf(at) - Date.now() < CLOSE_MS) return false
    if (!this.store(at, other)) return false
    try {
      // Woken right at the change, the room would have read the old time. From here on, only the other.
      if ((await this.sleep()) === "busy") return false
      const end = Date.now() + NOTICE_MS
      while (this.scheduled() === at && Date.now() < end) await pause()
      // By firing, the scheduler woke the room, which read the changed time: it must read the right one.
      await this.sleep()
    } finally {
      // If someone talked to the room meanwhile, it has scheduled another one, and that one wins.
      this.store(other, at)
    }
    return true
  }

  private sleep() {
    return this.engine.hibernate("Room", this.id)
  }

  private stored(): bigint | null {
    const file = this.engine.fileOf("Room", this.id)
    return this.read(file, "SELECT value AS at FROM _cf_METADATA WHERE key = 1")
  }

  private scheduled(): bigint | null {
    const file = this.engine.fileOf("Room")
    const query =
      "SELECT scheduled_time AS at FROM _cf_ALARM WHERE actor_id = ?"
    return this.read(file, query, this.id)
  }

  private read(file: string, query: string, ...values: string[]) {
    const db = open(file, true)
    try {
      const { at } = db.prepare(query).get(...values) ?? {}
      return typeof at === "bigint" ? at : null
    } catch {
      // A room that never scheduled an alarm does not have the table yet.
      return null
    } finally {
      db.close()
    }
  }

  /** Changes the time, if it is still `from`. */
  private store(from: bigint | null, to: bigint | null): boolean {
    const db = open(this.engine.fileOf("Room", this.id), false)
    try {
      // Or the close waits for the disk with the file locked. `workerd` waits for no lock: the room
      // would fail to open, and drop its connections.
      db.exec("PRAGMA synchronous = OFF")
      const query =
        "UPDATE _cf_METADATA SET value = ? WHERE key = 1 AND value IS ?"
      return db.prepare(query).run(to, from).changes === 1n
    } finally {
      db.close()
    }
  }
}
