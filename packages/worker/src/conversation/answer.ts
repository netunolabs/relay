import {
  applyLine,
  type Line,
  MAX_ANSWER_CHARS,
  type Part,
  type Turn,
  type TurnFrame,
} from "@netunolabs/relay-contract"
import type { Call } from "./calls.ts"
import type { Mark } from "./store.ts"

// The sum is the one of `charsOf`, part by part: each one takes a comma, except the last.
const EMPTY = 1
const sizeOf = (part: Part) => JSON.stringify(part).length + 1
const charsIn = (text: string) => JSON.stringify(text).length - 2
const sizeOfAll = (parts: Part[]) =>
  parts.reduce((sum, part) => sum + sizeOf(part), EMPTY)
const NEW_TEXT = sizeOf({ type: "text", text: "" })

const lineOf = (part: Part): Line =>
  part.type === "text" ? { type: "text", delta: part.text } : part

// Measuring the whole answer at every piece would freeze the room on a long one.
function growthOf(parts: Part[], line: Line): number {
  if (line.type === "text") {
    const joins = parts.at(-1)?.type === "text"
    return charsIn(line.delta) + (joins ? 0 : NEW_TEXT)
  }
  const old = parts.find((p) => p.type === "data" && p.id === line.id)
  return sizeOf(line) - (old ? sizeOf(old) : 0)
}

/** The start of a text that fits in `max` characters of JSON. */
function startOf(text: string, max: number): string {
  let [low, high] = [0, Math.max(0, Math.min(text.length, max))]
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (charsIn(text.slice(0, middle)) <= max) low = middle
    else high = middle - 1
  }
  return text.slice(0, low).toWellFormed()
}

/** An answer that an agent is writing. */
export class Answer {
  readonly turn: Turn
  /** The messages it answers. The first is from the person it acts for. */
  readonly calls: readonly Call[]
  /** Where the API can continue from, if the connection drops. */
  mark: Mark | null
  readonly cut = new AbortController()
  /** Whether there is something not on disk yet. */
  unsaved = false
  /** Whether the log already said that the database does not save its text, or its end. */
  warned = false
  private size: number
  private unseen: Part[] = []

  constructor(turn: Turn, calls: readonly Call[], mark: Mark | null = null) {
    this.turn = turn
    this.calls = calls
    this.mark = mark
    this.size = sizeOfAll(turn.parts)
  }

  /** In characters, like `charsOf`. */
  get chars(): number {
    return this.size
  }

  /** Everything it said so far stands, and the API continues from this point. */
  reach(cursor: string) {
    this.mark = { cursor, parts: this.turn.parts }
    this.unsaved = true
  }

  /**
   * Goes back to what stood at the mark: the rest will come again. Returns whether there was
   * more.
   */
  rewind(): boolean {
    const { turn, mark } = this
    if (!mark || mark.parts === turn.parts) return false
    turn.parts = mark.parts
    this.size = sizeOfAll(mark.parts)
    this.unseen = []
    this.unsaved = true
    return true
  }

  /** Adds, and returns whether it fit. Of a text over the limit, the start stays. */
  say(line: Line): boolean {
    const growth = growthOf(this.turn.parts, line)
    const over = this.size + growth - MAX_ANSWER_CHARS
    if (over <= 0) {
      this.add(line, growth)
      return true
    }
    if (line.type !== "text") return false
    const delta = startOf(line.delta, charsIn(line.delta) - over)
    if (delta) this.add({ type: "text", delta }, growth - over)
    return false
  }

  /** Replaces everything that was said, and returns whether it fit. */
  replace(parts: Part[]): boolean {
    const kept: Part[] = []
    this.turn.parts = kept
    this.size = EMPTY
    for (const part of parts) {
      const size = this.size + sizeOf(part)
      if (size > MAX_ANSWER_CHARS) {
        this.say(lineOf(part))
        return false
      }
      kept.push(part)
      this.size = size
    }
    return true
  }

  private add(line: Line, growth: number) {
    this.size += growth
    this.turn.parts = applyLine(this.turn.parts, line)
    this.unseen = applyLine(this.unseen, line)
    this.unsaved = true
  }

  /** What nobody has seen yet, in a single frame. */
  next(): TurnFrame["set"] {
    if (!this.unseen.length) return []
    const lines = this.unseen.map(lineOf)
    this.unseen = []
    return [{ id: this.turn.id, v: ++this.turn.v, lines }]
  }
}
