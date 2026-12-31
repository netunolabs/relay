import type { LiveMessage } from "./protocol.ts"

/** The part of a WebSocket used here, so a test can pass a fake one. */
export type Socket = Pick<WebSocket, "close" | "addEventListener">

export interface LinkOptions {
  open: () => Socket
  hear: (message: LiveMessage) => void
  /** It closed, and tries again in this many ms. */
  lost: (ms: number) => void
}

const WAIT_MS = { first: 500, most: 4_000 }

export const waitOf = (failures: number): number =>
  Math.min(WAIT_MS.first * 2 ** failures, WAIT_MS.most)

function messageOf(data: unknown): LiveMessage | null {
  try {
    const message: unknown = JSON.parse(String(data))
    const isMessage =
      typeof message === "object" && message !== null && "t" in message
    return isMessage ? (message as LiveMessage) : null
  } catch {
    return null
  }
}

/** The live channel. It connects again on its own until someone stops it. */
export class Link {
  private readonly options: LinkOptions
  private socket: Socket | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  private isWanted = false

  constructor(options: LinkOptions) {
    this.options = options
  }

  start() {
    if (this.isWanted) return
    this.isWanted = true
    this.connect()
  }

  /** Tries now, without waiting for the next attempt. */
  hurry() {
    if (!this.isWanted || this.socket) return
    clearTimeout(this.timer)
    this.connect()
  }

  stop() {
    this.isWanted = false
    clearTimeout(this.timer)
    const { socket } = this
    this.socket = null
    socket?.close()
  }

  private connect() {
    const socket = this.options.open()
    this.socket = socket
    const isCurrent = () => this.socket === socket
    socket.addEventListener("message", (event) => {
      const message = isCurrent() && messageOf((event as MessageEvent).data)
      if (!message) return
      this.failures = 0
      this.options.hear(message)
    })
    // A WebSocket that fails to open also closes: the `error` before it says nothing more.
    socket.addEventListener("close", () => {
      if (!isCurrent()) return
      this.socket = null
      const ms = waitOf(this.failures++)
      this.timer = setTimeout(() => this.connect(), ms)
      this.options.lost(ms)
    })
  }
}
