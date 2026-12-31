import { EventEmitter, once } from "node:events"
import type { TurnLine, TurnRequest } from "@netunolabs/relay-server"

// More than the 50 s in which the room retries, plus the time it takes to restart.
const UNHEARD_MS = 120_000
/** How often to ask the room if it still wants to listen. */
const ASK_MS = 1_000

/** A mark is how many lines the room has heard. */
const markAt = (heard: number): TurnLine => ({
  type: "mark",
  cursor: String(heard),
})

const isSpeech = ({ type }: TurnLine) => type === "text" || type === "data"

/** Whoever answers, until it is done or until the signal. */
export type Work = (signal: AbortSignal) => AsyncIterable<TurnLine>

/** The turn, and its conversation. */
type Place = Pick<TurnRequest, "turn" | "room" | "conversation">

/** Whether the room still waits for this answer. */
export type IsLive = (place: Place) => Promise<boolean>

/** An agent at work, and everything it has said. */
class Run {
  readonly place: Place
  private readonly lines: TurnLine[] = []
  private readonly news = new EventEmitter()
  private readonly cut = new AbortController()
  private readonly forget: () => void
  private readonly isLive: IsLive | undefined
  private isOver = false
  private listeners = 0
  private unheard: NodeJS.Timeout | undefined

  constructor(place: Place, agent: Work, forget: () => void, isLive?: IsLive) {
    this.place = place
    this.forget = forget
    this.isLive = isLive
    this.wait()
    void this.work(agent(this.cut.signal))
  }

  private async work(lines: AsyncIterable<TurnLine>) {
    try {
      for await (const line of lines) this.add(line)
    } catch (e) {
      if (!this.cut.signal.aborted) {
        console.error(e)
        this.add({ type: "error", code: "agent_failed" })
      }
    }
    this.isOver = true
    this.news.emit("line")
  }

  private add(line: TurnLine) {
    this.lines.push(line)
    this.news.emit("line")
  }

  /** Whether there is, or may be, more to hear from this mark on. */
  hasMore(from: number): boolean {
    const said = this.lines.length
    if (!Number.isInteger(from) || from < 0) return false
    return this.isOver ? from < said : from <= said
  }

  async *listen(from: number, signal: AbortSignal): AsyncIterable<TurnLine> {
    this.listeners++
    this.heard()
    try {
      yield markAt(from)
      for (let i = from; ; i++) {
        while (i === this.lines.length && !this.isOver)
          await once(this.news, "line", { signal })
        const line = this.lines[i]
        if (!line) return
        yield line
        if (isSpeech(line)) yield markAt(i + 1)
      }
    } finally {
      if (!--this.listeners) this.wait()
    }
  }

  private heard() {
    clearTimeout(this.unheard)
    this.unheard = undefined
  }

  private wait(leftMs = UNHEARD_MS) {
    const ms = this.isLive ? Math.min(ASK_MS, leftMs) : leftMs
    const ask = () => void this.ask(leftMs - ms)
    this.unheard = setTimeout(ask, ms).unref()
  }

  private async ask(leftMs: number) {
    const { unheard, place } = this
    // A relay that does not answer does not say that nobody listens any more.
    const isWanted =
      leftMs > 0 && (await this.isLive?.(place).catch(() => true))
    // Someone came back to listen while it was answering.
    if (this.unheard !== unheard) return
    if (isWanted) this.wait(leftMs)
    else this.forget()
  }

  stop() {
    this.heard()
    this.cut.abort()
  }
}

/**
 * The agents at work, one per turn. A connection that drops stops none of them: the room comes
 * back with the last mark it heard.
 */
export class Runs {
  private readonly all = new Map<string, Run>()
  private readonly isLive: IsLive | undefined

  /**
   * With `isLive`, a room that hangs up is asked if it still listens: without `sync`, nobody
   * tells the API that a person stopped the answer.
   */
  constructor(isLive?: IsLive) {
    this.isLive = isLive
  }

  start({ turn, room, conversation }: Place, signal: AbortSignal, agent: Work) {
    const forget = () => this.stop(turn)
    const run = new Run(
      { turn, room, conversation },
      agent,
      forget,
      this.isLive,
    )
    this.all.set(turn, run)
    return run.listen(0, signal)
  }

  /** What this turn says after the mark, or null if there is nothing more to hear. */
  resume(turn: string, signal: AbortSignal, after = "0") {
    const [run, from] = [this.all.get(turn), Number(after)]
    return run?.hasMore(from) ? run.listen(from, signal) : null
  }

  /** Nobody listens to this turn any more. */
  stop(turn: string) {
    this.all.get(turn)?.stop()
    this.all.delete(turn)
  }

  /** The room, or only a conversation of it, was deleted: no message will say it is over. */
  stopIn(room: string, conversation?: string) {
    for (const { place } of [...this.all.values()])
      if (
        place.room === room &&
        (conversation ?? place.conversation) === place.conversation
      )
        this.stop(place.turn)
  }
}
