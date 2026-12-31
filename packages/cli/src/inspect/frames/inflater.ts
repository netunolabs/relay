import { createInflateRaw, type InflateRaw } from "node:zlib"

// The protocol removes these four bytes from the end of each message.
const TAIL = Buffer.from([0, 0, 0xff, 0xff])

export interface Opened {
  /** Only the start, if it is over the limit. */
  data: Buffer
  bytes: number
}

/**
 * Inflates one direction of a connection. A message depends on the ones before it: all of them
 * go through here, in order, and one that fails breaks the next ones.
 */
export class Inflater {
  private readonly max: number
  private readonly keepsContext: boolean
  private stream: InflateRaw | null = null
  private parts: Buffer[] = []
  private kept = 0
  private bytes = 0
  private flaw: Error | null = null
  private settle: ((error: Error | null) => void) | null = null

  constructor(max: number, keepsContext: boolean) {
    this.max = max
    this.keepsContext = keepsContext
  }

  /** One at a time: the caller waits for the one before. */
  async open(message: Buffer): Promise<Opened> {
    if (this.flaw) throw this.flaw
    this.stream ??= this.start()
    const { stream } = this
    ;[this.parts, this.kept, this.bytes] = [[], 0, 0]
    await new Promise<void>((resolve, reject) => {
      this.settle = (error) => (error ? reject(error) : resolve())
      stream.write(Buffer.concat([message, TAIL]), () => this.done(null))
    })
    // With the block marked as the last, the stream ends there, and the next one starts from zero.
    if (stream.readableEnded || stream.destroyed) this.stream = null
    else if (!this.keepsContext) stream.reset()
    return { data: Buffer.concat(this.parts), bytes: this.bytes }
  }

  close() {
    this.stream?.close()
    this.fail(new Error("closed"))
  }

  private start(): InflateRaw {
    const stream = createInflateRaw()
    stream.on("data", (piece: Buffer) => {
      this.bytes += piece.length
      const some = piece.subarray(0, Math.max(0, this.max - this.kept))
      if (!some.length) return
      this.parts.push(Buffer.from(some))
      this.kept += some.length
    })
    stream.on("end", () => this.done(null))
    stream.on("error", (error) => this.fail(error))
    return stream
  }

  private fail(error: Error) {
    this.flaw ??= error
    this.done(error)
  }

  private done(error: Error | null) {
    this.settle?.(error)
    this.settle = null
  }
}
