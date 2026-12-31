import {
  DOC,
  type Gone,
  type SnapshotAnswer,
  type SnapshotCall,
  toBase64,
} from "@netunolabs/relay-contract"
import { Backoff } from "../room/backoff.ts"
import type { Log } from "../room/log.ts"
import type { Notes } from "../room/meta.ts"
import { causeOf, type Telemetry } from "../telemetry.ts"
import { type Upstream, UpstreamError } from "../upstream/index.ts"
import type { Limits } from "./limits.ts"
import type { Page } from "./page.ts"
import type { Snapshot } from "./snapshot.ts"

const HOUR = 3_600_000
// The rest of the entry, in the body the room would read to come back.
const ROW_BYTES = 100

export interface UpkeepHost {
  room(): string
  /** False after the room is deleted. */
  alive(): boolean
  /** Up to which entry the API confirmed the log. */
  acked(): number
  editor(): number
  page(): Page
  /** Saves what the page already shows and the log does not have yet. */
  flush(): void
  /** Drops the document in memory, which is unusable: the next one comes from SQLite. */
  discard(): void
  /** There is a new snapshot, with everything the page shows. */
  snapped(): void
  atomically(work: () => void): void
  gone(gone: Gone): Promise<unknown>
}

interface Parts {
  sql: SqlStorage
  notes: Notes
  log: Log
  snapshot: Snapshot
  telemetry: Telemetry
  upstream: () => Upstream
  limits: () => Limits
  host: UpkeepHost
}

interface Edited {
  seq: number
  at: number
}

/**
 * What the doc tidies up outside each edit: the local snapshot, what goes to the API, a version
 * when it stops changing, and the prune of what the API has.
 */
export class Upkeep {
  /** Up to which entry the API confirmed a snapshot. */
  sent = 0
  /** How much the log grew since the local snapshot, in bytes. */
  private loose = 0
  /** And how many steps it costs to rebuild from those entries on waking. */
  private effort = 0
  private edited: Edited = { seq: 0, at: 0 }
  private versioned = 0
  private pruned = 0
  private late = false
  /** Before this, no snapshot: the last one did not open. */
  private heldUntil = 0
  private readonly retry = new Backoff(HOUR)
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  restore() {
    const { notes, log, snapshot } = this.parts
    snapshot.restore()
    this.sent = notes.get("sent", 0)
    this.versioned = notes.get("versioned", 0)
    this.edited = JSON.parse(notes.get("edited", '{"seq":0,"at":0}')) as Edited
    this.retry.load(notes.get("snapshot-retry", Backoff.RESTED))
    this.loose = log.bytesAfter(snapshot.upto)
  }

  wrote(bytes: number) {
    this.loose += bytes
  }

  worked(steps: number) {
    this.effort += steps
  }

  /** When there is something to do, or `null`. */
  nextAt(): number | null {
    const all = [
      this.compactAt(),
      this.pushAt(),
      this.closeAt(),
      this.pruneAt(),
    ]
    const some = all.filter((at) => at !== null)
    return some.length ? Math.min(...some) : null
  }

  async run() {
    const { host } = this.parts
    if (isDue(this.compactAt())) this.compact()
    const version = isDue(this.closeAt())
    if (version || isDue(this.pushAt())) await this.push(version)
    if (host.alive() && isDue(this.pruneAt())) this.prune()
  }

  // Without the snapshot, the cold room would come back from a body too big to open.
  keptUntil(): number {
    const { limits, telemetry } = this.parts
    const bytes = this.unsent()
    const late = bytes > limits().coolBytes
    if (late && !this.late) telemetry.error("snapshot-late", { bytes })
    this.late = late
    return late ? Date.now() + HOUR : 0
  }

  private unsent(): number {
    return this.parts.log.bytesAfter(this.sent, ROW_BYTES)
  }

  private compactAt(): number | null {
    const { log, snapshot, limits } = this.parts
    if (log.seq <= snapshot.upto) return null
    const { compactMs, compactBytes, compactSteps } = limits()
    if (this.loose >= compactBytes || this.effort >= compactSteps)
      return this.heldUntil
    const due = Date.now() - log.ageAfter(snapshot.upto) + compactMs
    return Math.max(this.heldUntil, due)
  }

  // A snapshot ahead of the log would leave the API with a state it cannot trace.
  private pushAt(): number | null {
    const { snapshot, host } = this.parts
    const { upto } = snapshot
    return upto > this.sent && upto <= host.acked() ? this.retry.at : null
  }

  /**
   * The version waits for the doc to stop changing, and for the snapshot to cover the last
   * edit.
   */
  private closeAt(): number | null {
    const { log, snapshot, host, limits } = this.parts
    const { upto } = snapshot
    if (this.edited.seq <= this.versioned || log.seq !== upto) return null
    if (upto > host.acked()) return null
    return Math.max(this.retry.at, this.edited.at + limits().quietMs)
  }

  private pruneAt(): number | null {
    const { sql, limits } = this.parts
    const full = sql.databaseSize > limits().pruneAboveBytes
    return full && this.spare() > this.pruned ? 0 : null
  }

  /** Up to which entry the API has everything, in the log and in the snapshot. */
  private spare(): number {
    return Math.min(this.parts.host.acked(), this.sent)
  }

  // Two tabs can build the same document in different orders. The one that counts is the
  // snapshot's, and whoever sees another one starts over.
  private compact() {
    const { log, notes, snapshot, host, limits } = this.parts
    host.flush()
    const page = host.page()
    const opens = this.attempt("reopen-failed", () => {
      page.reopen()
      return true
    })
    // The old snapshot and the entries after it stay in place.
    if (!opens) {
      this.heldUntil = Date.now() + limits().compactMs
      return host.discard()
    }
    const sum = this.attempt("sum-failed", () => page.sum()) ?? ""
    const [state, text, upto] = [page.state(), page.text(), log.seq]
    // Only among the new entries: the others may already be pruned.
    const edited = log.lastBySomeone(snapshot.upto, "update") ?? this.edited
    host.atomically(() => {
      snapshot.save(upto, state, text, sum)
      notes.set("edited", JSON.stringify(edited))
    })
    snapshot.upto = upto
    this.edited = edited
    this.loose = 0
    this.effort = 0
    host.snapped()
  }

  private attempt<T>(ev: string, work: () => T): T | null {
    try {
      return work()
    } catch (e) {
      this.parts.telemetry.error(ev, { error: causeOf(e) })
      return null
    }
  }

  private async push(version: boolean) {
    const { notes, snapshot, telemetry, host } = this.parts
    const { upto } = snapshot
    const { seq } = this.edited
    const began = Date.now()
    const answer = await this.send(version)
    telemetry.measure("snapshot", {
      outcome: answer.outcome,
      ms: Date.now() - began,
      block: DOC,
    })
    if (!host.alive()) return
    if (answer instanceof UpstreamError) return this.failed(answer.reason)
    if (answer.outcome === "gone") return void (await host.gone(answer))
    this.sent = Math.max(this.sent, upto)
    notes.set("sent", this.sent)
    if (version) {
      this.versioned = seq
      notes.set("versioned", seq)
    }
    if (!this.retry.attempts) return
    this.retry.clear()
    notes.set("snapshot-retry", Backoff.RESTED)
  }

  private send(version: boolean): Promise<SnapshotAnswer | UpstreamError> {
    const { snapshot, host, upstream } = this.parts
    const state = snapshot.read("state")
    const call: SnapshotCall = {
      room: host.room(),
      upto: snapshot.upto,
      data: toBase64(state ?? new Uint8Array()),
      editor: host.editor(),
      text: snapshot.text(),
      version,
    }
    return upstream().snapshot(call).catch(UpstreamError.of)
  }

  private failed(reason: string) {
    const { notes, telemetry } = this.parts
    notes.set("snapshot-retry", this.retry.fail())
    const { attempts } = this.retry
    telemetry.warn("snapshot-retry", { reason, attempts })
  }

  private prune() {
    const { log, limits } = this.parts
    const upto = this.spare()
    if (!log.prune(upto, limits().pruneRows)) this.pruned = upto
  }
}

const isDue = (at: number | null) => at !== null && at <= Date.now()
