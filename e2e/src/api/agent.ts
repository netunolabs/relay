import { EventEmitter, once } from "node:events"
import { setTimeout as sleep } from "node:timers/promises"
import type { Message, TurnLine } from "@netunolabs/relay-server"

export interface Turn {
  agent: string
  by: string
  /** The whole conversation. */
  messages: Message[]
  /** The messages that ask, in the order of the conversation. */
  questions: Message[]
  /** Nobody listens any more: someone stopped the answer, or the room gave up on it. */
  signal: AbortSignal
}

/**
 * Whoever answers. Each line leaves at once. A slow agent sends a `ping` every 15 s, and one
 * that is done sends a `finish`.
 */
export type Agent = (turn: Turn) => AsyncIterable<TurnLine>

const PAUSE_MS = 40
const WORD_MS = 150
const pause = ({ signal }: Turn, ms = PAUSE_MS) =>
  sleep(ms, undefined, { signal })

export const textOf = ({ parts }: Pick<Message, "parts">): string =>
  parts.map((p) => (p.type === "text" ? p.text : "")).join("")

/** The last question: it picks the script. */
const askedOf = ({ questions }: Turn): string => {
  const last = questions.at(-1)
  return last ? textOf(last) : ""
}

/** What `echo` says back: every question, so the reader knows if one was lost. */
export const echoOf = (questions: string[]): string =>
  `You said: ${questions.join(" | ")}`

/** The number that comes after the first word. */
const numberOf = (turn: Turn) => Number(askedOf(turn).split(/\s+/)[1])

async function* echo(turn: Turn): AsyncIterable<TurnLine> {
  // Never in the middle of a word: an emoji cut in two arrives damaged.
  const said = echoOf(turn.questions.map(textOf))
  for (const delta of said.split(/(?<=\s)/)) {
    yield { type: "text", delta }
    await pause(turn)
  }
  yield { type: "finish" }
}

async function* tool(turn: Turn): AsyncIterable<TurnLine> {
  const part = { type: "data", id: "search-1", name: "tool" } as const
  yield { ...part, data: { name: "search", state: "running" } }
  await pause(turn)
  yield { ...part, data: { name: "search", state: "done", found: 3 } }
  yield* echo(turn)
}

async function* slow(turn: Turn): AsyncIterable<TurnLine> {
  for (let i = 0; i < 3; i++) {
    yield { type: "ping" }
    await pause(turn)
  }
  yield* echo(turn)
}

/** `/late 20` thinks in silence for 20 s, and only then answers. */
async function* late(turn: Turn): AsyncIterable<TurnLine> {
  await pause(turn, numberOf(turn) * 1_000)
  yield* echo(turn)
}

async function* failed(): AsyncIterable<TurnLine> {
  yield { type: "text", delta: "I started, but" }
  yield { type: "error", code: "model_failed" }
}

// biome-ignore lint/correctness/useYield: it only thinks
async function* thinking({ signal }: Turn): AsyncIterable<TurnLine> {
  if (!signal.aborted) await once(signal, "abort")
}

async function* silent(turn: Turn): AsyncIterable<TurnLine> {
  yield { type: "text", delta: "Back soon" }
  yield* thinking(turn)
}

async function* nothing(): AsyncIterable<TurnLine> {
  yield { type: "finish" }
}

async function* cut(): AsyncIterable<TurnLine> {
  yield { type: "text", delta: "I stopped midway" }
}

// biome-ignore lint/correctness/useYield: it breaks before it says anything
async function* broken(): AsyncIterable<TurnLine> {
  const error = new Error("an agent broke, because a scenario asked")
  // Without the stack, the log does not look like a real failure.
  error.stack = undefined
  throw error
}

async function* listener({ messages }: Turn): AsyncIterable<TurnLine> {
  yield { type: "text", delta: messages.map((m) => m.seq).join() }
  yield { type: "finish" }
}

/** `/talk 8` talks for 8 s. Without the number, for 2 to 20. */
async function* talker(turn: Turn): AsyncIterable<TurnLine> {
  const asked = numberOf(turn)
  const seconds = asked > 0 ? asked : 2 + Math.random() * 18
  // By words and not by the clock: a machine that stops for a while does not make it shorter.
  const words = (seconds * 1_000) / WORD_MS
  // With the number, the reader knows if a word is missing.
  for (let i = 1; i <= words; i++) {
    yield { type: "text", delta: `word-${i} ` }
    await pause(turn, WORD_MS)
  }
  yield { type: "finish" }
}

/** Who ended the last answer of an agent. Empty: it is still answering, or never answered. */
export type Ended = "agent" | "room" | ""

/** The agents of this API. The first word of the last question picks the script. */
export class Cast {
  private readonly scripts = new Map<string, Agent>([
    ["/search", tool],
    ["/slow", slow],
    ["/late", late],
    ["/error", failed],
    ["/silence", silent],
    ["/think", thinking],
    ["/nothing", nothing],
    ["/cut", cut],
    ["/break", broken],
    ["/heard", listener],
    ["/talk", talker],
    ["/dictate", (turn) => this.dictated(turn)],
  ])
  private readonly words = new Map<string, (string | null)[]>()
  private readonly spoken = new EventEmitter()
  private readonly ends = new Map<string, Ended>()
  private readonly turns = new Map<string, number>()

  /** Dictates the next word of an agent in `/dictate`. `null` ends its answer. */
  say(agent: string, word: string | null) {
    this.wordsOf(agent).push(word)
    this.spoken.emit(agent)
  }

  ended(agent: string): Ended {
    return this.ends.get(agent) ?? ""
  }

  /** How many answers an agent has started. */
  started(agent: string): number {
    return this.turns.get(agent) ?? 0
  }

  async *answer(turn: Turn): AsyncIterable<TurnLine> {
    const { agent, signal } = turn
    const [first = ""] = askedOf(turn).split(/\s/, 1)
    this.ends.delete(agent)
    this.turns.set(agent, this.started(agent) + 1)
    try {
      yield* (this.scripts.get(first) ?? echo)(turn)
    } finally {
      this.ends.set(agent, signal.aborted ? "room" : "agent")
    }
  }

  private wordsOf(agent: string): (string | null)[] {
    const words = this.words.get(agent) ?? []
    this.words.set(agent, words)
    return words
  }

  private async *dictated({ agent, signal }: Turn): AsyncIterable<TurnLine> {
    // A word can arrive before the question. The next ones belong to this answer, and not to one
    // that an abandoned room still holds.
    const words = this.wordsOf(agent).splice(0)
    this.words.set(agent, words)
    try {
      for (;;) {
        while (!words.length) await once(this.spoken, agent, { signal })
        const delta = words.shift() ?? null
        if (delta === null) break
        yield { type: "text", delta }
      }
      yield { type: "finish" }
    } finally {
      if (this.words.get(agent) === words) this.words.delete(agent)
    }
  }
}
