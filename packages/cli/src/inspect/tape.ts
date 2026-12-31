import type { Body, Rows, RowsAsk } from "./protocol.ts"
import { MAX_BODY_BYTES, USUAL_ROWS } from "./protocol.ts"

const NONE = Buffer.alloc(0)

/** The start of a body, up to the limit. */
export class Kept {
  /** The whole size. */
  bytes = 0
  isGone = false
  private parts: Buffer[] = []
  private size = 0

  static of(data: Buffer, bytes = data.length): Kept {
    const kept = new Kept()
    kept.add(data)
    kept.bytes = bytes
    return kept
  }

  add(piece: Buffer) {
    this.bytes += piece.length
    const some = piece.subarray(0, Math.max(0, MAX_BODY_BYTES - this.size))
    if (this.isGone || !some.length) return
    // A copy: the chunk is a window over the whole read of the socket, and would keep it in memory.
    this.parts.push(Buffer.from(some))
    this.size += some.length
  }

  get held(): number {
    return this.size
  }

  get isWhole(): boolean {
    return !this.isGone && this.size === this.bytes
  }

  get data(): Buffer {
    if (this.parts.length > 1) this.parts = [Buffer.concat(this.parts)]
    return this.parts[0] ?? NONE
  }

  forget() {
    this.isGone = true
    this.parts = []
    this.size = 0
  }
}

const HEX_BYTES = 512

const bytesOf = (data: Buffer): Body["content"] => ({
  is: "bytes",
  hex: data.toString("hex", 0, HEX_BYTES),
})

function textOf(data: Buffer, isWhole: boolean): Body["content"] {
  try {
    if (isWhole) return { is: "json", value: JSON.parse(data.toString()) }
  } catch {}
  return { is: "text", text: data.toString() }
}

/** A kept body, as the screen receives it. */
export function bodyOf(kept: Kept, isBinary = false): Body {
  const { bytes, isWhole, isGone, data } = kept
  const content: Body["content"] = isGone
    ? { is: "gone" }
    : isBinary
      ? bytesOf(data)
      : textOf(data, isWhole)
  return { bytes, isWhole, content }
}

/** The last records of a kind, with a limit on how many and another on the size of the bodies. */
export class Tape<T extends { n: number }> {
  private readonly items: T[] = []
  private readonly most: number
  private readonly maxBytes: number
  private readonly bodiesOf: (item: T) => Kept[]
  private count = 0
  private held = 0
  /** The next one to lose its body. */
  private lightest = 0

  constructor(
    most: number,
    maxBytes = Infinity,
    bodiesOf: (item: T) => Kept[] = () => [],
  ) {
    this.most = most
    this.maxBytes = maxBytes
    this.bodiesOf = bodiesOf
  }

  add(make: (n: number) => T): T {
    const item = make(++this.count)
    this.items.push(item)
    this.weigh(item, 0)
    if (this.items.length > this.most) this.dropOldest()
    return item
  }

  /** Counts how much a body grew since `before`, and drops the oldest ones over the limit. */
  weigh(item: T, before: number) {
    this.held += this.weightOf(item) - before
    while (this.held > this.maxBytes && this.lightest < this.items.length - 1) {
      const old = this.items[this.lightest++]
      if (old) this.lighten(old)
    }
  }

  weightOf(item: T): number {
    return this.bodiesOf(item).reduce((sum, kept) => sum + kept.held, 0)
  }

  find(n: number): T | null {
    const first = this.items[0]
    return first ? (this.items[n - first.n] ?? null) : null
  }

  since(n: number): T[] {
    const first = this.items[0]
    return first ? this.items.slice(Math.max(0, n + 1 - first.n)) : []
  }

  get last(): number {
    return this.count
  }

  /** The last ones that pass the filter, oldest first. */
  rows(
    { before = Infinity, max = USUAL_ROWS }: RowsAsk,
    fits: (item: T) => boolean,
  ): Rows<T> {
    const rows: T[] = []
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i]
      if (!item || item.n >= before || !fits(item)) continue
      if (rows.length === max) return { rows: rows.reverse(), hasMore: true }
      rows.push(item)
    }
    return { rows: rows.reverse(), hasMore: false }
  }

  private dropOldest() {
    const old = this.items.shift()
    if (old) this.lighten(old)
    this.lightest = Math.max(0, this.lightest - 1)
  }

  private lighten(item: T) {
    this.held -= this.weightOf(item)
    for (const kept of this.bodiesOf(item)) kept.forget()
  }
}
