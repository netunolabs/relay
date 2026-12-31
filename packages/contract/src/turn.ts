import {
  cleanText,
  type Line,
  type Message,
  type Part,
  partsOf,
} from "./conversation.ts"
import { isAgent, isName, isPerson, isRoom } from "./names.ts"

/** With nothing for this long, the room ends the turn. A busy agent sends a `ping`. */
export const TURN_QUIET_MS = 60_000
export const MAX_LINE_CHARS = 1_000_000
export const MAX_CURSOR_CHARS = 512

/** What the room sends in `POST <handler URL>/turn`. */
export interface TurnRequest {
  room: string
  conversation: string
  /** The id of the answer. Sent again, it is the same request, and does not charge twice. */
  turn: string
  agent: string
  /** Who asked the first question. */
  by: string
  /** The message that asks, or the first of them. */
  replyTo: string
  /** Every message that asks, when there is more than one. */
  answers?: string[]
  /**
   * What the API has not confirmed, of the last 50, and the questions it lacks. Never empty. From the
   * database, use only what came before the first one here.
   */
  messages: Message[]
  /** The last mark the room heard: go on from it, without starting another. Only the last message comes. */
  after?: string
}

const isMessage = (v: unknown): v is Message => {
  const m = v as Partial<Message> | null
  return (
    typeof m === "object" &&
    m !== null &&
    typeof m.id === "string" &&
    typeof m.actor === "string" &&
    Array.isArray(m.parts)
  )
}

const isIds = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((id) => typeof id === "string")

// It goes back to the API as it came, also after going through the room's disk.
export const isCursor = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= MAX_CURSOR_CHARS &&
  v === cleanText(v)

/** For the receiver. */
export function turnOf(body: Record<string, unknown>): TurnRequest | null {
  const { room, conversation, turn, agent, by, replyTo } = body
  const { messages, answers, after } = body
  if (!isRoom(room) || !isName(conversation) || typeof turn !== "string")
    return null
  if (!isAgent(agent) || !isPerson(by)) return null
  if (!Array.isArray(messages) || !messages.every(isMessage)) return null
  if (typeof replyTo !== "string" || !messages.length) return null
  if (answers !== undefined && !isIds(answers)) return null
  if (after !== undefined && !isCursor(after)) return null
  return {
    ...{ room, conversation, turn, agent, by, replyTo, messages },
    ...(answers ? { answers } : {}),
    ...(after === undefined ? {} : { after }),
  }
}

/** A line of the answer, in NDJSON. The room ignores what it does not know. */
export type TurnLine =
  | Line
  | { type: "ping" }
  /**
   * The room has heard everything up to here. After a drop, it repeats the request with this `cursor`
   * in `after`. Without a mark, the drop ends the answer.
   */
  | { type: "mark"; cursor: string }
  /** With `parts`, they replace what was said so far. `null` is the same as none. */
  | { type: "finish"; parts?: Part[] }
  | { type: "error"; code: string }

const MAX_CODE = 64

/** `null` is a damaged line, and `ping` also stands for what the room does not know. */
export function turnLineOf(text: string): TurnLine | null {
  let line: Record<string, unknown> | null
  try {
    line = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof line !== "object" || line === null) return null
  const { type, delta, code, cursor } = line
  if (type === "text") {
    const [part] = partsOf([{ type, text: delta }]) ?? []
    return part?.type === "text" ? { type, delta: part.text } : null
  }
  if (type === "data") {
    const [part] = partsOf([line]) ?? []
    return part?.type === "data" ? part : null
  }
  if (type === "mark" && isCursor(cursor)) return { type, cursor }
  if (type === "error") {
    const said = typeof code === "object" ? "error" : String(code ?? "error")
    return { type, code: cleanText(said.slice(0, MAX_CODE)) || "error" }
  }
  if (type !== "finish") return { type: "ping" }
  const { parts = null } = line
  if (parts === null) return { type }
  const all = partsOf(parts)
  return all && { type, parts: all }
}
