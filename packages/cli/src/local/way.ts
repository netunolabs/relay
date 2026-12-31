import type { Duplex } from "node:stream"

/** How much longer each piece takes, and how much that varies up or down, in ms. */
export interface Delay {
  ms: number
  jitter: number
}

interface Parcel {
  bytes: Buffer
  /** When it reaches the other side, on the clock of `performance`. */
  at: number
}

/** How many bytes can be on their way before reading stops. */
const MAX_WAITING = 4_000_000

/** One direction of a connection. Carries the bytes in order, and can stop and delay them. */
export class Way {
  delay: Delay | null = null
  isFrozen = false
  /** Reads even when frozen: without reading, Node does not notice that the other side closed. */
  isAlert = false
  private readonly from: Duplex
  private readonly to: Duplex
  private readonly arrived: (bytes: Buffer) => void
  private readonly parcels: Parcel[] = []
  private waiting = 0
  private isEnded = false
  private isClosed = false
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(from: Duplex, to: Duplex, arrived: (bytes: Buffer) => void) {
    this.from = from
    this.to = to
    this.arrived = arrived
    from.on("data", (bytes: Buffer) => this.take(bytes))
    from.once("end", () => {
      this.isEnded = true
      this.flow()
    })
    from.once("close", () => {
      this.isClosed = true
      this.flow()
    })
    to.on("drain", () => this.flow())
    to.once("close", () => clearTimeout(this.timer))
  }

  take(bytes: Buffer) {
    this.parcels.push({ bytes, at: this.arrivalOf() })
    this.waiting += bytes.length
    this.flow()
  }

  freeze(isFrozen: boolean) {
    this.isFrozen = isFrozen
    this.flow()
  }

  slow(delay: Delay | null) {
    this.delay = delay
    if (!delay) for (const parcel of this.parcels) parcel.at = 0
    this.flow()
  }

  /** A piece never overtakes the one before it: it is a single connection, and TCP keeps the order. */
  private arrivalOf(): number {
    const { ms, jitter } = this.delay ?? { ms: 0, jitter: 0 }
    const late = Math.max(0, ms + jitter * (Math.random() * 2 - 1))
    return Math.max(this.parcels.at(-1)?.at ?? 0, performance.now() + late)
  }

  private flow() {
    clearTimeout(this.timer)
    if (this.to.destroyed) return
    while (!this.isFrozen && !this.to.writableNeedDrain) {
      const [next] = this.parcels
      if (!next) return this.finish()
      const wait = next.at - performance.now()
      if (wait > 0) {
        this.timer = setTimeout(() => this.flow(), wait)
        break
      }
      this.parcels.shift()
      this.waiting -= next.bytes.length
      this.arrived(next.bytes)
      this.to.write(next.bytes)
    }
    this.steer()
  }

  private steer() {
    const isFull = this.to.writableNeedDrain || this.waiting > MAX_WAITING
    if (isFull || (this.isFrozen && !this.isAlert)) this.from.pause()
    else this.from.resume()
  }

  /** Everything arrived. The end of one side only passes to the other after this. */
  private finish() {
    this.steer()
    const { to } = this
    if (this.isEnded || this.isClosed) to.end()
    if (!this.isClosed) return
    // Destroyed before the write, it would throw away what has not left yet.
    if (to.writableFinished) to.destroy()
    else to.once("finish", () => to.destroy())
  }
}
