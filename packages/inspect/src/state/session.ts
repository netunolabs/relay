import { type Api, type Refused, refusedOf } from "../api/client.ts"
import { Link, type Socket, waitOf } from "../api/live.ts"
import {
  type CallRow,
  type Fault,
  type FrameRow,
  type LineRow,
  type LiveMessage,
  type LogRow,
  MAX_CALLS,
  MAX_FRAMES,
  MAX_LOGS,
  type Panel,
  type RoomRow,
  type Status,
} from "../api/protocol.ts"
import { LiveRows } from "./live-rows.ts"

/** `opening` is only before the first answer. After it, no connection is `lost`. */
export type LinkState = "opening" | "open" | "lost"

export interface Listed<T> {
  rows: readonly T[]
  isRead: boolean
  error: Refused | null
  hasMore: boolean
}

export interface State {
  link: LinkState
  status: Status | null
  /** `null` before the first read. */
  rooms: readonly RoomRow[] | null
  /** Whether there are rooms that the list did not bring. Only in the cloud. */
  hasMoreRooms: boolean
  roomsError: Refused | null
  lines: readonly LineRow[]
  faults: readonly Fault[]
  frames: Listed<FrameRow>
  calls: Listed<CallRow>
  logs: Listed<LogRow>
}

const ROOMS_MS = 400
/** The cloud does not tell when something changes: the screen asks. */
const CLOUD_MS = 30_000
const NOTHING = { rows: [], isRead: false, error: null, hasMore: false }

export interface SessionOptions {
  api: Api
  open: () => Socket
}

/** What the screen knows of `start`, live. */
export class Session {
  state: State = {
    ...{ link: "opening", status: null, lines: [], faults: [] },
    ...{ rooms: null, hasMoreRooms: false, roomsError: null },
    ...{ frames: NOTHING, calls: NOTHING, logs: NOTHING },
  }
  /** Which parts of which rooms someone already asked to read: `my-room people`. */
  readonly asked = new Set<string>()
  private readonly api: Api
  private readonly link: Link
  private readonly listeners = new Set<() => void>()
  private readonly frames: LiveRows<FrameRow>
  private readonly calls: LiveRows<CallRow>
  private readonly logs: LiveRows<LogRow>
  /** In the cloud, the room whose calls are read. */
  private callsRoom: string | null = null
  private roomsTimer: ReturnType<typeof setTimeout> | undefined
  private nextTimer: ReturnType<typeof setTimeout> | undefined
  private failures = 0

  constructor({ api, open }: SessionOptions) {
    this.api = api
    this.link = new Link({
      open,
      hear: (message) => this.hear(message),
      lost: () => this.set({ link: "lost" }),
    })
    this.frames = this.listed("frames", MAX_FRAMES, api.frames)
    this.calls = this.listed("calls", MAX_CALLS, (ask) =>
      api.calls({ ...ask, room: this.callsRoom }),
    )
    this.logs = this.listed("logs", MAX_LOGS, api.logs)
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Asks for the status first, and only then opens the channel: the cloud has none. */
  async start(): Promise<void> {
    clearTimeout(this.nextTimer)
    try {
      const status = await this.api.status()
      this.failures = 0
      if (status.place === "local") return this.link.start()
      this.meet(status)
      await this.read()
      this.nextTimer = setTimeout(() => void this.start(), CLOUD_MS)
    } catch {
      this.set({ link: "lost" })
      const ms = waitOf(this.failures++)
      this.nextTimer = setTimeout(() => void this.start(), ms)
    }
  }

  /** Tries now, without waiting for the next attempt. */
  retry() {
    if (this.state.status?.place === "local") this.link.hurry()
    else void this.start()
  }

  has(panel: Panel): boolean {
    return this.state.status?.panels.includes(panel) ?? false
  }

  /** In the cloud, the list of every room is too short to find the calls of a single one in it. */
  readCallsOf(room: string | null) {
    if (this.state.status?.place !== "cloud" || room === this.callsRoom) return
    this.callsRoom = room
    this.calls.forget()
    void this.calls.fill()
  }

  setFaults(faults: readonly Fault[]) {
    this.set({ faults })
  }

  private listed<T extends { n: number }>(
    name: "frames" | "calls" | "logs",
    max: number,
    page: ConstructorParameters<typeof LiveRows<T>>[0]["page"],
  ): LiveRows<T> {
    const list: LiveRows<T> = new LiveRows<T>({
      max,
      page,
      changed: () => {
        const { rows, isRead, error, hasMore } = list
        this.set({ [name]: { rows, isRead, error, hasMore } })
      },
    })
    return list
  }

  private hear(message: LiveMessage) {
    switch (message.t) {
      case "hello": {
        const { status, lines, faults } = message
        this.meet(status)
        this.set({ lines, faults })
        return void this.read()
      }
      case "frames":
        return this.frames.hear(message.rows)
      case "calls":
        return this.calls.hear(message.rows)
      case "logs":
        return this.logs.hear(message.rows)
      case "lines":
        return this.set({ lines: message.lines })
      case "faults":
        return this.set({ faults: message.faults })
      case "rooms":
        this.roomsTimer ??= setTimeout(() => {
          this.roomsTimer = undefined
          void this.readRooms()
        }, ROOMS_MS)
    }
  }

  /** A `start` with another start time is another one: its numbers begin again. The rooms are the same. */
  private meet(status: Status) {
    const before = this.state.status
    this.set({ link: "open", status })
    if (!before || before.at === status.at) return
    for (const list of [this.frames, this.calls, this.logs]) list.forget()
  }

  /** Reads every panel that the source has. */
  async read(): Promise<void> {
    const reads = [
      this.has("rooms") && this.readRooms(),
      this.has("frames") && this.frames.fill(),
      this.has("calls") && this.calls.fill(),
      this.has("logs") && this.logs.fill(),
    ]
    await Promise.all(reads)
  }

  /** On a failure the old list stays, and the next `rooms` message asks for it again. */
  private async readRooms(): Promise<void> {
    try {
      const { rooms, hasMore } = await this.api.rooms()
      this.set({ rooms, hasMoreRooms: hasMore, roomsError: null })
    } catch (e) {
      this.set({ roomsError: refusedOf(e) })
    }
  }

  private set(change: Partial<State>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
