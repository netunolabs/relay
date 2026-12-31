import { setTimeout as sleep } from "node:timers/promises"
import {
  type Message,
  questionsOf,
  Relay,
  type TurnLine,
  type TurnRequest,
} from "@netunolabs/relay-server"
import { type NodeHandler, toNode } from "@netunolabs/relay-server/node"
import type { Keys } from "./keys.ts"

const WORD_MS = 40
/** A huge question would take minutes to repeat. */
const MAX_WORDS = 60
const GOODBYE =
  "I am only the example agent of relay start: use your own with --agent."

const textOf = ({ parts }: Message): string =>
  parts.map((part) => (part.type === "text" ? part.text : "")).join("")

/** What it says to the person who asked. */
export function replyTo(request: TurnRequest): string {
  const ids = questionsOf(request)
  const asked = request.messages.filter(({ id }) => ids.includes(id))
  const words = asked.map(textOf).join(" ").split(/\s+/).filter(Boolean)
  const said = words.slice(0, MAX_WORDS).join(" ")
  const more = words.length > MAX_WORDS ? "…" : ""
  return said ? `You said: ${said}${more}\n\n${GOODBYE}` : GOODBYE
}

async function* repeat(
  request: TurnRequest,
  signal: AbortSignal,
): AsyncGenerator<TurnLine> {
  // Never in the middle of a word: an emoji split in two arrives damaged.
  for (const delta of replyTo(request).split(/(?<=\s)/)) {
    yield { type: "text", delta }
    await sleep(WORD_MS, undefined, { signal })
  }
  yield { type: "finish" }
}

/** An agent that answers to any name. It uses the SDK as the agent of any app does. */
export const exampleAgent = (keys: Keys): NodeHandler =>
  toNode(new Relay(keys).handler({ turn: repeat }))
