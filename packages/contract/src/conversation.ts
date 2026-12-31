import { isAgent, isId, isName, isPerson, isSystem } from "./names.ts"
import { CLOCK_SKEW_MS, isPast } from "./times.ts"

/** In characters of the JSON of the parts. Anything larger goes as a file that the message cites. */
export const MAX_POST_CHARS = 50_000
export const MAX_ANSWER_CHARS = 500_000
export const MAX_AGENTS_ASKED = 3
const MAX_PARTS = 1_000
const MAX_DEPTH = 100

export interface TextPart {
  type: "text"
  text: string
}

/** What the relay carries without understanding it: a tool, an attachment, a mention. */
export interface DataPart {
  type: "data"
  /** The same id, in the same message, replaces what was there. */
  id: string
  name: string
  data: unknown
}

export type Part = TextPart | DataPart

export type MessageStatus = "done" | "stopped" | "interrupted" | "failed"

export interface Message {
  id: string
  seq: number
  actor: string
  by: string | null
  at: number
  parts: Part[]
  status: MessageStatus
  /** Why it did not finish. */
  reason?: string
  /** The agents it asks: the ones it names, and the ones the conversation always calls. */
  to?: string[]
  /** On an answer, the message that asked. */
  replyTo?: string
  /** Every message it answers, when there is more than one. `replyTo` is the first. */
  answers?: string[]
  stoppedBy?: string
}

/** What goes in the `data` of a log entry: the rest is already in the columns. */
export type SavedMessage = Omit<Message, "seq" | "actor" | "by" | "at">

/** An answer still being written. When it ends, it becomes the message with the same id. */
export interface Turn {
  id: string
  agent: string
  by: string
  replyTo: string
  answers?: string[]
  at: number
  /** Goes up with each frame. A gap means that one was missed. */
  v: number
  parts: Part[]
}

/** A message waiting for an agent that is still answering another one. */
export interface Waiting {
  /** The id of the message. */
  id: string
  agent: string
  by: string
}

/** The messages that this answer is for. */
export const questionsOf = ({
  replyTo,
  answers,
}: Pick<Message, "replyTo" | "answers">): string[] =>
  answers ?? (replyTo === undefined ? [] : [replyTo])

/** A piece of an answer. */
export type Line =
  | { type: "text"; delta: string }
  | { type: "data"; id: string; name: string; data: unknown }

export interface PostFrame {
  t: "post"
  conversation: string
  id: string
  parts: Part[]
  to?: string[]
}

/**
 * Stops an answer, and the queue goes on. The id of a waiting message takes it out of the queue of
 * every agent. A writer in the room can stop any of them.
 */
export interface StopFrame {
  t: "stop"
  conversation: string
  id: string
}

/** Asks again for an agent's last answer, if it did not end well. Otherwise, nothing happens. */
export interface RetryFrame {
  t: "retry"
  conversation: string
  /** The id of the answer. */
  id: string
}

/** Comes when the conversation opens: the last messages, and what is being written. */
export interface ConversationFrame {
  t: "conversation"
  conversation: string
  messages: Message[]
  answering: Turn[]
  waiting?: Waiting[]
}

export interface MessageFrame {
  t: "message"
  conversation: string
  message: Message
}

/** An agent started to answer. Sent again, it replaces what you had of the answer. */
export interface AnsweringFrame {
  t: "answering"
  conversation: string
  turn: Turn
}

/** The whole queue, on every change. */
export interface WaitingFrame {
  t: "waiting"
  conversation: string
  waiting: Waiting[]
}

export interface TurnFrame {
  t: "turn"
  conversation: string
  set: { id: string; v: number; lines: Line[] }[]
}

/** The agent finished with nothing to say. */
export interface EndFrame {
  t: "end"
  conversation: string
  id: string
}

/** The room saved the message. */
export interface PostedFrame {
  t: "posted"
  conversation: string
  id: string
  seq: number
}

/** The exact state of a conversation, now. */
export interface ConversationState {
  seq: number
  messages: Message[]
  answering: Turn[]
  waiting?: Waiting[]
}

export const charsOf = (parts: Part[]): number => JSON.stringify(parts).length

// Postgres `jsonb` refuses the null character and a lone surrogate, and a refused entry would stop
// the delivery of the room.
export const cleanText = (s: string): string =>
  s.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "\uFFFD")

const isDeeper = (v: unknown, levels: number): boolean =>
  typeof v === "object" &&
  v !== null &&
  (!levels || Object.values(v).some((x) => isDeeper(x, levels - 1)))

function clean(v: unknown): unknown {
  if (typeof v === "string") return cleanText(v)
  if (Array.isArray(v)) return v.map(clean)
  if (typeof v !== "object" || v === null) return v
  const entries = Object.entries(v).map(([k, x]) => [cleanText(k), clean(x)])
  return Object.fromEntries(entries)
}

function partOf(v: unknown): Part | null {
  const p = v as Partial<Record<string, unknown>> | null
  if (typeof p !== "object" || p === null) return null
  const { type, text, id, name, data = null } = p
  if (type === "text")
    return typeof text === "string" ? { type, text: cleanText(text) } : null
  if (type !== "data" || typeof id !== "string" || typeof name !== "string")
    return null
  if (isDeeper(data, MAX_DEPTH)) return null
  return { type, id: cleanText(id), name: cleanText(name), data: clean(data) }
}

/** The parts that a sender gave, already cleaned. */
export function partsOf(v: unknown): Part[] | null {
  if (!Array.isArray(v)) return null
  const parts = v.map(partOf)
  return parts.every((p) => p !== null) ? parts : null
}

export interface Post {
  id: string
  parts: Part[]
  to: string[]
}

/** A list of agents that fits in a message, without repeats. */
export const agentsOf = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length <= MAX_AGENTS_ASKED && v.every(isAgent)
    ? [...new Set(v)]
    : null

/** What someone writes, checked and cleaned. The caller checks the conversation. */
export function postOf(body: Record<string, unknown>): Post | null {
  const { id, to: called = [] } = body
  const parts = partsOf(body.parts)
  const to = agentsOf(called)
  if (!isId(id) || !parts?.length || !to) return null
  return parts.length > MAX_PARTS ? null : { id, parts, to }
}

/** A message sent through the API, on behalf of an agent, a person or the app itself. */
export interface MessageCall extends Post {
  conversation: string
  actor: string
  /** The person it acts for. A person's message has none, and an app's may have none if it calls nobody. */
  by?: string
  /** When the API read the permission. */
  iat: number
}

export function messageCallOf(
  body: Record<string, unknown>,
): MessageCall | null {
  const { conversation, actor, by, iat } = body
  const post = postOf(body)
  if (!post || !isName(conversation)) return null
  const isAlone = by === undefined
  const isSigned = isPerson(actor)
    ? isAlone
    : (isAgent(actor) || isSystem(actor)) && isPerson(by)
  const isNotice = isSystem(actor) && isAlone && !post.to.length
  if (!isSigned && !isNotice) return null
  if (!isPast(iat, CLOCK_SKEW_MS)) return null
  return {
    ...post,
    conversation,
    actor: actor as string,
    ...(by === undefined ? {} : { by: by as string }),
    iat,
  }
}

const MAX_HISTORY = 200
const USUAL_HISTORY = 50

/** Asks for the messages of a conversation that come before a `seq`, or the last ones. */
export interface HistoryCall {
  conversation: string
  before?: number
  max: number
}

/** In the order of the conversation. */
export interface HistoryAnswer {
  messages: Message[]
}

const isUpTo = (v: unknown, max: number): v is number =>
  Number.isInteger(v) && (v as number) > 0 && (v as number) <= max

export function historyOf(body: Record<string, unknown>): HistoryCall | null {
  const { conversation, before, max = USUAL_HISTORY } = body
  if (!isName(conversation) || !isUpTo(max, MAX_HISTORY)) return null
  if (before === undefined) return { conversation, max }
  return isUpTo(before, Number.MAX_SAFE_INTEGER)
    ? { conversation, before, max }
    : null
}

/** The room and the screen both run this, so the two cannot disagree. */
export function applyLine(parts: Part[], line: Line): Part[] {
  if (line.type === "text") {
    const last = parts.at(-1)
    return last?.type === "text"
      ? [...parts.slice(0, -1), { ...last, text: last.text + line.delta }]
      : [...parts, { type: "text", text: line.delta }]
  }
  const known = parts.findIndex((p) => p.type === "data" && p.id === line.id)
  return known < 0 ? [...parts, line] : parts.with(known, line)
}
