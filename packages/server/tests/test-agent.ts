import { messageOf, type RelayHandlers, type TurnLine } from "../src/index.ts"
import type { RelayStore } from "../src/store.ts"
import { type CheckOptions, checkApi } from "../src/testing/index.ts"
import { CALLBACK_SECRET } from "./fake-relay.ts"
import { relay } from "./peer.ts"

const url = "https://api.test/internal/relay"

export const ABOUT = { agent: "agent:writer", by: "user:ana" }

const nap = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done()
    const timer = setTimeout(done, ms).unref()
    signal.addEventListener("abort", () => {
      clearTimeout(timer)
      done()
    })
  })

type Turn = NonNullable<RelayHandlers["turn"]>

interface Habits {
  /** What tells a turn to stop, when it is not the room hanging up. */
  stopOf?: (turn: string) => AbortSignal
  hasMarks?: boolean
  /** It starts again on a request that it already had. */
  isForgetful?: boolean
}

/** How long an agent goes on when it does not stop as it should: longer than the check waits. */
const STUBBORN_MS = 60_000

/** An agent that speaks for half a second, which turns are still speaking, and how many it started. */
export function testAgent(habits: Habits = {}) {
  const { stopOf, hasMarks = false, isForgetful = false } = habits
  const working = new Set<string>()
  const started: string[] = []
  async function* talk(from: number, heard: AbortSignal, stop: AbortSignal) {
    for (let i = from; i < 5; i++) {
      if (heard.aborted) return void (await nap(STUBBORN_MS, stop))
      if (hasMarks) yield { type: "mark", cursor: `${i}` } satisfies TurnLine
      yield { type: "text", delta: "hi " } satisfies TurnLine
      await nap(100, heard)
    }
    yield { type: "finish" } satisfies TurnLine
  }
  async function* answer(turn: string, from: number, signal: AbortSignal) {
    working.add(turn)
    try {
      yield* talk(from, signal, stopOf?.(turn) ?? signal)
    } finally {
      working.delete(turn)
    }
  }
  const turn: Turn = ({ turn, after }, signal) => {
    const isNew = !started.includes(turn)
    if (!isNew && after === undefined && !isForgetful)
      return { code: "repeated" }
    if (isNew || isForgetful) started.push(turn)
    return answer(turn, Number(after ?? 0), signal)
  }
  return {
    turn,
    isWorking: (turn: string) => working.has(turn),
    starts: (turn: string) => started.filter((id) => id === turn).length,
  }
}

/** An API that meets every rule: its agent sends marks, and stops on the message of its turn. */
export function wholeApi(store: RelayStore, habits: Habits = {}) {
  const cuts = new Map<string, AbortController>()
  const stopOf = (turn: string) => {
    const cut = cuts.get(turn) ?? new AbortController()
    cuts.set(turn, cut)
    return cut.signal
  }
  const sync: RelayStore["sync"] = async (batch) => {
    const { answer, fresh } = await store.append(batch)
    for (const line of fresh)
      if (line.kind === "message") cuts.get(messageOf(line)?.id ?? "")?.abort()
    return answer
  }
  const { turn, ...about } = testAgent({ stopOf, hasMarks: true, ...habits })
  return { app: { ...store, sync, turn }, about: { ...ABOUT, ...about } }
}

export const optionsOf = (
  handlers: RelayHandlers,
  change: Partial<CheckOptions> = {},
): CheckOptions => ({
  ...{ url, callbackSecret: CALLBACK_SECRET },
  fetch: relay.handler(handlers),
  ...change,
})

/** The rules that ended this way, and the reason for each one. */
export async function rulesOf(
  options: CheckOptions,
  outcome: "failed" | "skipped",
) {
  const results = await checkApi(options)
  const found = results.filter((result) => result.outcome === outcome)
  return new Map(found.map(({ name, why }) => [name, why ?? ""]))
}
