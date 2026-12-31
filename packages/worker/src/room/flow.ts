import { MARK } from "@netunolabs/relay-contract"

const STEP = 256_000

interface Line {
  own: number
  read: number
  asked: number
  marks: Map<string, { upto: number; at: number }>
}

/**
 * What each connection has not proved it read. The runtime does not tell: what it does not read
 * stays in the memory of the room, without a limit.
 */
export class Flow {
  static readonly STEP = STEP
  private shared = 0
  private sharedAsked = 0
  private readonly lines = new Map<string, Line>()

  // In memory only: a room that sleeps has already let go of what it had to deliver.
  private line(id: string): Line {
    const known = this.lines.get(id)
    if (known) return known
    const line: Line = {
      own: -this.shared,
      read: 0,
      asked: 0,
      marks: new Map(),
    }
    this.lines.set(id, line)
    return line
  }

  private sent(line: Line): number {
    return this.shared + line.own
  }

  /** How much already went out to this connection. */
  sentTo(id: string): number {
    return this.sent(this.line(id))
  }

  /** Returns whether it is time to ask everyone for the proof. */
  toAll(bytes: number): boolean {
    this.shared += bytes
    if (this.shared - this.sharedAsked < STEP) return false
    this.sharedAsked = this.shared
    return true
  }

  /** Returns whether it is time to ask this connection for the proof. */
  toOne(id: string, bytes: number): boolean {
    const line = this.line(id)
    line.own += bytes
    return this.sent(line) - line.asked >= STEP
  }

  // The code belongs to one connection only: without reading, it could not return the code, not
  // even with help from another.
  mark(id: string): string {
    const line = this.line(id)
    const code = crypto.randomUUID().slice(0, 8)
    line.asked = this.sent(line)
    line.marks.set(code, { upto: line.asked, at: Date.now() })
    return `${MARK}${code}`
  }

  /** False if the mark is not one of those that went out to this connection. */
  read(id: string, mark: string): boolean {
    const line = this.line(id)
    const { upto } = line.marks.get(mark.slice(MARK.length)) ?? {}
    if (upto === undefined) return false
    line.read = upto
    for (const [code, one] of line.marks)
      if (one.upto <= upto) line.marks.delete(code)
    return true
  }

  /**
   * What it has not proved it read out of what the marks cover, or only of the marks that went
   * out up to `by`.
   */
  owed(id: string, by = Number.POSITIVE_INFINITY): number {
    const { marks, read = 0 } = this.lines.get(id) ?? {}
    let last = read
    for (const { upto, at } of marks?.values() ?? [])
      if (at <= by) last = Math.max(last, upto)
    return last - read
  }

  keep(ids: Set<string>) {
    for (const id of this.lines.keys()) if (!ids.has(id)) this.lines.delete(id)
  }
}
