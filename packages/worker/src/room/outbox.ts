import type {
  Block,
  Gone,
  LogEntry,
  SyncAnswer,
  SyncBatch,
} from "@netunolabs/relay-contract"
import type { RoomLimits } from "../limits.ts"
import type { Telemetry } from "../telemetry.ts"
import { type Upstream, UpstreamError } from "../upstream/index.ts"
import { Backoff } from "./backoff.ts"
import type { Log } from "./log.ts"
import type { Notes } from "./meta.ts"

const BATCH_ROWS = 500
const BATCH_BYTES = 1_000_000
const MAX_REWINDS = 3
const STOPPED_MS = 3_600_000
const LATE_MS = 300_000
// How long a block keeps its place before it gives way to another one that waits.
const TURN_MS = 5_000

export interface OutboxHost {
  room(): string
  /** False after the block leaves the room: an answer that comes late does not count. */
  alive(): boolean
  gone(gone: Gone): Promise<unknown>
}

interface Parts {
  limits: () => RoomLimits
  block: Block
  /** How long it waits, in ms, to gather what is written. */
  delay: number
  log: Log
  notes: Notes
  upstream: () => Upstream
  telemetry: Telemetry
  host: OutboxHost
}

interface Refusal {
  at: number
  detail: string
  /** When the log last mentioned this. */
  said: number
}

/** Takes the log of a block to the API: in order, at least once, without giving up. */
export class Outbox {
  acked = 0
  stopped: Refusal | null = null
  private readonly retry = new Backoff(60_000)
  private draining: Promise<void> | null = null
  private saidLateAt = 0
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  get attempts(): number {
    return this.retry.attempts
  }

  get pending(): number {
    return this.parts.log.seq - this.acked
  }

  get age(): number {
    return this.pending ? this.parts.log.ageAfter(this.acked) : 0
  }

  restore(acked: number) {
    const { notes } = this.parts
    this.acked = acked
    const stopped = notes.get("stopped", "")
    this.stopped = stopped ? (JSON.parse(stopped) as Refusal) : null
    this.retry.load(notes.get("retry", Backoff.RESTED))
  }

  resume() {
    this.stopped = null
    this.parts.notes.set("stopped", "")
  }

  /** When the alarm has to come back for the delivery, or `null`. */
  nextAt(): number | null {
    const { log, delay } = this.parts
    if (this.stopped)
      return Math.max(this.retry.at, this.stopped.said + STOPPED_MS)
    if (!this.pending) return null
    // Each block has its own pace: the alarm of one does not bring forward the delivery of another.
    const written = log.oldestAfter(this.acked) ?? 0
    return Math.max(this.retry.at, written + delay)
  }

  isDue(now: number): boolean {
    const at = this.nextAt()
    return at !== null && at <= now
  }

  /**
   * Takes what is already due, or everything. One run at a time: two would take the same
   * entries.
   */
  drain(all = false): Promise<void> {
    this.draining ??= this.deliver(all).finally(() => {
      this.draining = null
    })
    return this.draining
  }

  private async deliver(all: boolean): Promise<void> {
    const { limits, log, host } = this.parts
    if (this.stopped) return this.remind(this.stopped)
    const most = limits().sweepMs
    const stop = Date.now() + (all ? most : Math.min(TURN_MS, most))
    let rewinds = 0
    while (this.pending) {
      // What was written during the last batch waits for the next interval.
      if (!all && !this.isDue(Date.now())) return
      if (Date.now() > stop) return
      const entries = log.after(this.acked, BATCH_ROWS, BATCH_BYTES)
      const [first, last] = [entries[0], entries.at(-1)]
      if (!first || !last)
        return this.halt("the log no longer has the entries the API is missing")
      const answer = await this.send(first, last, entries)
      if (!answer || !host.alive()) return
      if (answer.outcome === "gone") return void (await host.gone(answer))
      if (answer.outcome === "diverged")
        return this.halt(
          `the API has other entries under the same numbers, up to ${answer.last}`,
        )
      const lost = answer.outcome === "gap" && ++rewinds > MAX_REWINDS
      if (answer.last > log.seq || lost)
        return this.halt(`api at ${answer.last}, room at ${log.seq}`)
      // The API may have more than this batch carried. What comes after it still has to be
      // compared: it may be other content under the same numbers.
      this.ack(Math.min(answer.last, last.seq))
    }
    this.calm()
  }

  // No error stops the room: a 401 in the middle of a secret swap passes on its own, and a stopped
  // room would wait for someone.
  private async send(
    first: LogEntry,
    last: LogEntry,
    entries: LogEntry[],
  ): Promise<SyncAnswer | null> {
    const { block, host, upstream, telemetry } = this.parts
    const batch: SyncBatch = {
      room: host.room(),
      block,
      from: first.seq,
      to: last.seq,
      entries,
    }
    const began = Date.now()
    const age = Math.max(0, began - first.at)
    const answer = await upstream().sync(batch).catch(UpstreamError.of)
    telemetry.measure("sync", {
      outcome: answer.outcome,
      count: entries.length,
      ms: Date.now() - began,
      age,
      block,
    })
    if (!(answer instanceof UpstreamError)) return answer
    if (host.alive()) this.failed(answer.reason)
    return null
  }

  private halt(detail: string) {
    const now = Date.now()
    this.stop({ at: now, detail, said: now })
  }

  // Once an hour: with people in the room the alarm keeps passing here, and a repeated line would
  // hide another room's error.
  private remind(stopped: Refusal) {
    const now = Date.now()
    if (now - stopped.said >= STOPPED_MS) this.stop({ ...stopped, said: now })
  }

  private stop(stopped: Refusal) {
    const { block, notes, log, telemetry } = this.parts
    this.stopped = stopped
    notes.set("stopped", JSON.stringify(stopped))
    const { at, detail } = stopped
    const { acked } = this
    const { seq } = log
    telemetry.error("outbox-stopped", { block, at, detail, acked, seq })
  }

  failed(reason: string) {
    const { block, notes, log, telemetry } = this.parts
    notes.set("retry", this.retry.fail())
    log.save(this.acked)
    const { attempts, pending, age } = this
    // A delay has its own alert: as an error, it would set off both.
    const late = age >= LATE_MS
    const fields = { block, reason, attempts, pending, age }
    telemetry.warn(late ? "outbox-late" : "outbox-retry", fields)
  }

  /** A block that was not tried yet has not failed, and it can be late too. */
  warnIfLate() {
    const { attempts, pending, age, stopped } = this
    if (stopped || attempts || age < LATE_MS) return
    const now = Date.now()
    if (now - this.saidLateAt < LATE_MS) return
    this.saidLateAt = now
    const { block, telemetry } = this.parts
    const fields = { block, reason: "waiting", attempts, pending, age }
    telemetry.warn("outbox-late", fields)
  }

  private ack(last: number) {
    this.acked = last
    this.parts.log.save(last)
    this.calm()
  }

  private calm() {
    if (!this.retry.attempts) return
    this.retry.clear()
    this.parts.notes.set("retry", Backoff.RESTED)
  }
}
