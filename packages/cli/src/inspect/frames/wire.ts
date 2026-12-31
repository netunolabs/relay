/** A WebSocket message, with its parts already joined, or a control frame. */
export interface Packet {
  op: "text" | "binary" | "close" | "ping" | "pong"
  isCompressed: boolean
  /** Unmasked. Only the start, if it is over the limit and the rest is not needed. */
  data: Buffer
  /** The whole size. */
  bytes: number
  /** What it took on the network. */
  wire: number
}

/** What does not follow the protocol. After it, there is no way to know where the next frame starts. */
export class BadWire extends Error {}

export interface Limits {
  /** How much is kept of a message that does not need to be decompressed. */
  plain: number
  /** A compressed one over this is not read. */
  compressed: number
}

interface Head {
  isLast: boolean
  isCompressed: boolean
  op: number
  mask: Buffer | null
  /** The one from the header. */
  size: number
  length: number
}

interface Building {
  op: "text" | "binary"
  isCompressed: boolean
  parts: Buffer[]
  bytes: number
  kept: number
  wire: number
}

const NAMES: Record<number, Packet["op"]> = {
  1: "text",
  2: "binary",
  8: "close",
  9: "ping",
  10: "pong",
}
const CONTINUATION = 0
const FIRST_CONTROL = 8
const MAX_CONTROL = 125

function headOf(b: Buffer): Head | null {
  if (b.length < 2) return null
  const [first = 0, second = 0] = b
  const op = first & 0x0f
  if (first & 0x30 || (op !== CONTINUATION && !NAMES[op]))
    throw new BadWire("a frame that is not from a WebSocket")
  const short = second & 0x7f
  const extra = short === 127 ? 8 : short === 126 ? 2 : 0
  const isMasked = (second & 0x80) !== 0
  const size = 2 + extra + (isMasked ? 4 : 0)
  if (b.length < size) return null
  const length =
    extra === 8
      ? Number(b.readBigUInt64BE(2))
      : extra === 2
        ? b.readUInt16BE(2)
        : short
  const isLast = (first & 0x80) !== 0
  if (op >= FIRST_CONTROL && (!isLast || length > MAX_CONTROL))
    throw new BadWire("a control frame that is split or too big")
  return {
    ...{ isLast, op, size, length, isCompressed: (first & 0x40) !== 0 },
    mask: isMasked ? Buffer.from(b.subarray(size - 4, size)) : null,
  }
}

/** An unmasked copy. The original goes on to the other side, and nobody may touch it. */
function copyOf(from: Buffer, mask: Buffer | null, at: number): Buffer {
  const out = Buffer.from(from)
  if (mask)
    for (let i = 0; i < out.length; i++)
      out[i] = (out[i] as number) ^ (mask[(at + i) & 3] as number)
  return out
}

/** Reads the frames of one direction as the bytes arrive, in pieces of any size. */
export class WireReader {
  private readonly limits: Limits
  private rest: Buffer = Buffer.alloc(0)
  private head: Head | null = null
  /** How much of the current frame has come. */
  private seen = 0
  private control: Buffer[] = []
  private building: Building | null = null

  constructor(limits: Limits) {
    this.limits = limits
  }

  *read(bytes: Buffer): Generator<Packet> {
    let left = this.rest.length ? Buffer.concat([this.rest, bytes]) : bytes
    this.rest = Buffer.alloc(0)
    for (;;) {
      if (!this.head) {
        this.head = headOf(left)
        if (!this.head) break
        this.begin(this.head)
        left = left.subarray(this.head.size)
      }
      const part = left.subarray(0, this.head.length - this.seen)
      left = left.subarray(part.length)
      this.keep(this.head, part)
      if (this.seen < this.head.length) break
      const done = this.end(this.head)
      this.head = null
      if (done) yield done
    }
    // A slice of the socket's read would keep the whole read in memory.
    this.rest = Buffer.from(left)
  }

  private begin({ op, size, isCompressed }: Head) {
    this.seen = 0
    if (op >= FIRST_CONTROL) return
    if (op === CONTINUATION) {
      if (!this.building) throw new BadWire("the continuation of nothing")
      this.building.wire += size
      return
    }
    if (this.building) throw new BadWire("a message inside another")
    this.building = {
      ...{ op: op === 1 ? "text" : "binary", isCompressed, wire: size },
      ...{ parts: [], bytes: 0, kept: 0 },
    }
  }

  private keep({ op, mask }: Head, part: Buffer) {
    const at = this.seen
    this.seen += part.length
    if (op >= FIRST_CONTROL) {
      this.control.push(copyOf(part, mask, at))
      return
    }
    const { building } = this
    if (!building) return
    building.bytes += part.length
    building.wire += part.length
    const { plain, compressed } = this.limits
    const max = building.isCompressed ? compressed : plain
    const some = part.subarray(0, Math.max(0, max - building.kept))
    if (!some.length) return
    building.parts.push(copyOf(some, mask, at))
    building.kept += some.length
  }

  private end({ op, isLast, size, length }: Head): Packet | null {
    if (op >= FIRST_CONTROL) {
      const data = Buffer.concat(this.control)
      this.control = []
      const wire = size + length
      const name = NAMES[op] as Packet["op"]
      return { op: name, isCompressed: false, data, bytes: length, wire }
    }
    const { building } = this
    if (!isLast || !building) return null
    this.building = null
    const { parts, op: name, isCompressed, bytes, wire } = building
    return { op: name, isCompressed, data: Buffer.concat(parts), bytes, wire }
  }
}

const END = "\r\n\r\n"
const MAX_HEAD = 64_000

/** Splits the HTTP header of the handshake from what comes after it. */
export class HeadReader {
  private rest: Buffer = Buffer.alloc(0)

  /** Null until the empty line arrives. */
  read(bytes: Buffer): { head: string; left: Buffer } | null {
    const all = Buffer.concat([this.rest, bytes])
    const end = all.indexOf(END)
    if (end < 0) {
      if (all.length > MAX_HEAD) throw new BadWire("a header with no end")
      this.rest = all
      return null
    }
    this.rest = Buffer.alloc(0)
    const head = all.toString("latin1", 0, end)
    return { head, left: all.subarray(end + END.length) }
  }
}
