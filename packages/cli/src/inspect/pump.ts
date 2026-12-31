import type { Calls } from "./calls.ts"
import type { Rooms } from "./disk/rooms.ts"
import type { Recorder } from "./frames/recorder.ts"
import type { Logbook } from "./logbook.ts"
import type { Chaos, LineRow, LiveMessage, Status } from "./protocol.ts"

const BATCH_MS = 100
/** The frames that fit in a batch. The screen notices the gap in `n`. */
const MAX_BATCH = 500
const LINES_MS = 500
const ROOMS_MS = 1_000

export interface PumpParts {
  status: Status
  recorder: Recorder
  calls: Calls
  logbook: Logbook
  rooms: Rooms
  chaos: Chaos
}

type Hear = (message: LiveMessage) => void

/** Changes when someone enters or leaves a room. */
const crowdOf = (lines: LineRow[]): string =>
  lines
    .flatMap(({ room }) => room ?? [])
    .sort()
    .join(" ")

/** Tells the open screens what changed, in batches. With none open, it does nothing. */
export class Pump {
  private readonly parts: PumpParts
  private readonly ears = new Set<Hear>()
  private frames = 0
  private logs = 0
  private lines = ""
  private crowd = ""
  private disk = ""
  private stop: (() => void) | null = null

  constructor(parts: PumpParts) {
    this.parts = parts
  }

  listen(hear: Hear): () => void {
    if (!this.ears.size) this.start()
    const { status, recorder, chaos } = this.parts
    hear({
      ...{ t: "hello", status },
      ...{ lines: recorder.lines(), faults: chaos.faults() },
    })
    this.ears.add(hear)
    return () => {
      this.ears.delete(hear)
      if (!this.ears.size) this.close()
    }
  }

  close() {
    this.stop?.()
    this.stop = null
  }

  private start() {
    const { recorder, logbook, calls, chaos } = this.parts
    // The screen asks the lists for what came before.
    this.frames = recorder.last
    this.logs = logbook.last
    const lines = recorder.lines()
    this.lines = JSON.stringify(lines)
    this.crowd = crowdOf(lines)
    calls.changed()
    const timers = [
      setInterval(() => this.tellRows(), BATCH_MS),
      setInterval(() => this.tellLines(), LINES_MS),
      setInterval(() => void this.tellRooms(), ROOMS_MS),
    ]
    const quiet = chaos.changed(() => {
      this.tell({ t: "faults", faults: chaos.faults() })
      this.tellLines()
    })
    this.stop = () => {
      for (const timer of timers) clearInterval(timer)
      quiet()
    }
  }

  private tell(message: LiveMessage) {
    for (const hear of this.ears) hear(message)
  }

  private tellRows() {
    const { recorder, logbook, calls } = this.parts
    const frames = recorder.since(this.frames, MAX_BATCH)
    const logs = logbook.since(this.logs)
    const called = calls.changed()
    this.frames = recorder.last
    this.logs = logbook.last
    if (frames.length) this.tell({ t: "frames", rows: frames })
    if (called.length) this.tell({ t: "calls", rows: called })
    if (logs.length) this.tell({ t: "logs", rows: logs })
  }

  private tellLines() {
    const lines = this.parts.recorder.lines()
    const now = JSON.stringify(lines)
    if (now === this.lines) return
    this.lines = now
    this.tell({ t: "lines", lines })
    const crowd = crowdOf(lines)
    if (crowd === this.crowd) return
    this.crowd = crowd
    // Leaving a room that has other people does not change its disk.
    this.tell({ t: "rooms" })
  }

  private async tellRooms() {
    const mark = await this.parts.rooms.mark().catch(() => this.disk)
    if (mark === this.disk) return
    this.disk = mark
    this.tell({ t: "rooms" })
  }
}
