import { type Block, isBlock } from "./blocks.ts"
import { agentsOf, cleanText } from "./conversation.ts"
import { isEditor } from "./doc.ts"
import { isName, isRoom } from "./names.ts"
import { isPast } from "./times.ts"

/** With `data` in base64: a Yjs `update`, the `editor` version or a `message` in JSON. */
export interface LogEntry {
  seq: number
  /** An `update` has a single author, and can join what they wrote within one delivery interval. */
  kind: string
  actor: string
  by: string | null
  /** The time of the first edit in it. */
  at: number
  binds: number[] | null
  data: string
}

/** Each block numbers and delivers its own entries: one that stops does not hold up the others. */
export interface SyncBatch {
  room: string
  block: Block
  from: number
  to: number
  entries: LogEntry[]
}

/** The API deleted this block, or the whole room. The copy here is deleted too. */
export interface Gone {
  outcome: "gone"
  at: number
  room?: boolean
}

/** Always with status 200. Any other status means the API is down, and the room keeps trying. */
export type SyncAnswer =
  | { outcome: "stored" | "gap" | "diverged"; last: number }
  | Gone

/** The state of the doc up to the entry `upto`, in a single Yjs update. */
export interface Snapshot {
  upto: number
  data: string
  /** The lowest editor version that can still write to it. */
  editor: number
}

export interface SnapshotCall extends Snapshot {
  room: string
  /** The plain text of each field, for search. */
  text: Record<string, string>
  /** The doc stopped changing here for a while: it is worth keeping as a version. */
  version: boolean
}

/** Always with status 200, like sync. */
export type SnapshotAnswer = { outcome: "stored" } | Gone

/**
 * What the API has of a block. An unused one comes back empty, with `last: 0`. Only a deleted one, or
 * one of a room that does not exist, is 404 `not_found`.
 */
export interface BlockState {
  last: number
  snapshot: Snapshot | null
  entries: LogEntry[]
  clients: [number, string][]
  /** In a conversation, the messages from before `entries` that someone can still repeat. */
  ids?: [id: string, seq: number, actor: string][]
  /** In a conversation, the agents that every message from a person calls. */
  agents?: string[]
}

const isSeq = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0

type Loose<T> = { [K in keyof T]?: unknown }

function objectOf<T>(body: string): Loose<T> | null {
  try {
    const v: unknown = JSON.parse(body)
    return typeof v === "object" && v !== null ? v : null
  } catch {
    return null
  }
}

const goneOf = ({ outcome, at, room }: Loose<Gone>): Gone | null =>
  outcome === "gone" && isPast(at)
    ? { outcome, at, ...(room === true ? { room } : {}) }
    : null

export function answerOf(body: string): SyncAnswer | null {
  const answer = objectOf<Gone & { last: number }>(body)
  if (!answer) return null
  const { last } = answer
  const outcome: unknown = answer.outcome
  if (outcome !== "stored" && outcome !== "gap" && outcome !== "diverged")
    return goneOf(answer)
  return isSeq(last) ? { outcome, last } : null
}

export function snapshotAnswerOf(body: string): SnapshotAnswer | null {
  const answer = objectOf<Gone>(body)
  if (!answer) return null
  return (answer.outcome as unknown) === "stored"
    ? { outcome: "stored" }
    : goneOf(answer)
}

const isEntry = (v: unknown): v is LogEntry => {
  const e = v as LogEntry | null
  return (
    typeof e === "object" &&
    e !== null &&
    isSeq(e.seq) &&
    isSeq(e.at) &&
    typeof e.kind === "string" &&
    typeof e.actor === "string" &&
    (e.by === null || typeof e.by === "string") &&
    (e.binds === null || (Array.isArray(e.binds) && e.binds.every(isSeq))) &&
    typeof e.data === "string"
  )
}

/** For the receiver: a batch with a gap would confirm an entry that nobody kept. */
export function batchOf(body: string): SyncBatch | null {
  const { room, block, from, to, entries } = objectOf<SyncBatch>(body) ?? {}
  if (!isRoom(room) || !isBlock(block)) return null
  if (!isSeq(from) || from < 1) return null
  if (!Array.isArray(entries) || !entries.every(isEntry)) return null
  const whole = entries.every((e, i) => e.seq === from + i)
  const full = entries.length > 0 && to === from + entries.length - 1
  return whole && full ? { room, block, from, to, entries } : null
}

/**
 * For the receiver: what to answer to a batch, knowing how far it has kept. With `stored`, only what
 * comes after `last` is left to save.
 */
export function judge(
  { from, to, entries }: SyncBatch,
  last: number,
  known: (seq: number) => Pick<LogEntry, "at" | "actor"> | undefined,
): SyncAnswer {
  if (from > last + 1) return { outcome: "gap", last }
  // A repeated entry must be the same entry: a room that went back in time brings others with the
  // same numbers.
  const other = entries.some((e) => {
    const k = e.seq <= last ? known(e.seq) : undefined
    return k && (k.at !== e.at || k.actor !== e.actor)
  })
  if (other) return { outcome: "diverged", last }
  return { outcome: "stored", last: Math.max(last, to) }
}

const isSnapshot = (v: unknown): v is Snapshot => {
  const s = v as Loose<Snapshot> | null
  return (
    typeof s === "object" &&
    s !== null &&
    isSeq(s.upto) &&
    typeof s.data === "string" &&
    isEditor(s.editor)
  )
}

function textOf(v: unknown): Record<string, string> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null
  const fields = Object.entries(v)
  if (!fields.every(([k, x]) => isName(k) && typeof x === "string")) return null
  return Object.fromEntries(fields.map(([k, x]) => [k, cleanText(x)]))
}

/** For the receiver. */
export function snapshotOf(body: string): SnapshotCall | null {
  const call = objectOf<SnapshotCall>(body)
  const { room, version } = call ?? {}
  const text = textOf(call?.text)
  if (!isSnapshot(call) || !isRoom(room)) return null
  if (!text || typeof version !== "boolean") return null
  const { upto, data, editor } = call
  return { room, upto, data, editor, text, version }
}

const isClient = (v: unknown): v is [number, string] =>
  Array.isArray(v) && isSeq(v[0]) && typeof v[1] === "string"

const isKnownId = (v: unknown): v is [string, number, string] =>
  Array.isArray(v) &&
  typeof v[0] === "string" &&
  isSeq(v[1]) &&
  typeof v[2] === "string"

const isKnownIds = (v: unknown): v is [string, number, string][] =>
  Array.isArray(v) && v.every(isKnownId)

// The start can be missing: a conversation brings only the last messages. The middle and the end cannot.
function reaches({ last, snapshot, entries }: BlockState): boolean {
  const upto = snapshot?.upto ?? 0
  const [first] = entries
  if (upto > last || !first) return upto === last
  const whole = entries.every((e, i) => e.seq === first.seq + i)
  const joined = !snapshot || first.seq <= upto + 1
  return whole && joined && entries.at(-1)?.seq === last
}

/** Half a state would open the block with content that is not its own. */
export function stateOf(body: string): BlockState | null {
  const answer = objectOf<BlockState>(body)
  if (!answer) return null
  const { last, entries, clients, ids, snapshot = null } = answer
  if (!isSeq(last) || !(snapshot === null || isSnapshot(snapshot))) return null
  if (!Array.isArray(entries) || !entries.every(isEntry)) return null
  if (!Array.isArray(clients) || !clients.every(isClient)) return null
  const state = { last, snapshot, entries, clients }
  if (!reaches(state)) return null
  const agents = answer.agents === undefined ? [] : agentsOf(answer.agents)
  if (!agents || !(ids === undefined || isKnownIds(ids))) return null
  return {
    ...state,
    ...(ids ? { ids } : {}),
    ...(agents.length ? { agents } : {}),
  }
}
