import { isAgent, isId, isName, isPerson, MAX_NAME } from "./names.ts"
import { isPresence } from "./presence.ts"
import type { Blocked } from "./refusal.ts"
import { CLOCK_SKEW_MS, isPast } from "./times.ts"

/** One edit, and everything someone brings at once when they come back from offline. */
export const MAX_EDIT_BYTES = 1_500_000
export const MAX_CATCH_UP_BYTES = 3_000_000
/** How many fields with some text fit in one doc. */
export const MAX_FIELDS = 100

/** Comes when the doc opens on this connection, and again when any of this changes. */
export interface DocFrame {
  t: "doc"
  /** The ticket lets it write, and the editor in this tab knows every editor block in the doc. */
  write: boolean
  /** The lowest editor version that can still write here. */
  editor: number
  /** Which document someone's copy belongs to: when the doc is rebuilt, it gets another number. */
  gen: number
  /** Only what shrinks the doc gets in: it is full, or the room reached its daily limit. */
  blocked: Blocked | null
}

/** An editor opened this field. If it is empty, the room puts the first block in it, one for everyone. */
export interface FieldFrame {
  t: "field"
  field: string
  /** The Yjs name of the block that the field starts with. */
  seed: string
}

/** Asks the room to save now what is only in memory: the tab is about to go, or a `saved` is taking long. */
export interface SaveFrame {
  t: "save"
}

const TYPES = [
  // How far the room has saved. A writer answers with an `all`, and the rest may have been lost.
  "ask",
  // What the asker lacks. A client's holds only its own characters, and everything that was deleted.
  "all",
  "edit",
  // Saved: what the client sent up to `n`, and each `edit` it got since it opened the doc, or since
  // the last `ask`.
  "saved",
  // Asks for the doc. The `all` that answers it carries the same number.
  "open",
] as const

/** The doc in a binary message, in both directions. */
export interface DocMessage {
  t: (typeof TYPES)[number]
  /** The number the client gave to what it sent. Zero on what the room sends on its own. */
  n: number
  data: Uint8Array
}

const HEADER = 5
const NONE = new Uint8Array()

/** One byte for the type, four for the number, and then the rest. */
export function packDoc(
  t: DocMessage["t"],
  n = 0,
  data: Uint8Array = NONE,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(HEADER + data.byteLength)
  out[0] = TYPES.indexOf(t) + 1
  new DataView(out.buffer).setUint32(1, n)
  out.set(data, HEADER)
  return out
}

export function readDoc(frame: Uint8Array): DocMessage | null {
  const t = TYPES[(frame[0] ?? 0) - 1]
  if (!t || frame.byteLength < HEADER) return null
  const { buffer, byteOffset } = frame
  const n = new DataView(buffer, byteOffset).getUint32(1)
  return { t, n, data: frame.subarray(HEADER) }
}

const MAX_EDITOR = 65_535
const EDITOR = 2

export const isEditor = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_EDITOR

export interface Opening {
  /** Comes back in the `all`: the answer to an old request does not fit a document that came later. */
  n: number
  /** The editor version of this tab. */
  editor: number
  /** What the tab already has. */
  vector: Uint8Array
}

/** Goes as a message or, on connect, in the URL, in base64url. */
export function packOpen({ n, editor, vector }: Opening) {
  const data = new Uint8Array(EDITOR + vector.byteLength)
  new DataView(data.buffer).setUint16(0, editor)
  data.set(vector, EDITOR)
  return packDoc("open", n, data)
}

export function openingOf({ t, n, data }: DocMessage): Opening | null {
  if (t !== "open" || data.byteLength < EDITOR) return null
  const { buffer, byteOffset } = data
  const editor = new DataView(buffer, byteOffset).getUint16(0)
  return { n, editor, vector: data.subarray(EDITOR) }
}

const SEED = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

export function fieldOf(
  body: Record<string, unknown>,
): Pick<FieldFrame, "field" | "seed"> | null {
  const { field, seed } = body
  return isName(field) && typeof seed === "string" && SEED.test(seed)
    ? { field, seed }
    : null
}

/** An edit asked for through the API, on behalf of an agent or a person. */
export interface EditCall {
  /** The same `op` writes only once. */
  op: string
  actor: string
  by?: string
  name: string
  /** When the API read the permission. */
  iat: number
  /** The editor version of the code that built the edit. */
  editor: number
  /** A Yjs update, made on top of what the `state` route returned. */
  update: string
  /** What an agent shows in its presence, on top of what it already showed. */
  presence?: Record<string, unknown>
}

/** The exact state of the doc, now. */
export interface DocState {
  seq: number
  editor: number
  data: string
  /** The plain text of each field that has some. */
  text: Record<string, string>
}

export function editOf(body: Record<string, unknown>): EditCall | null {
  const { op, actor, by, name, iat, editor, update, presence } = body
  const person = isPerson(actor) && by === undefined
  if (!isId(op) || !(person || (isAgent(actor) && isPerson(by)))) return null
  if (typeof name !== "string" || name.length > MAX_NAME) return null
  if (!isPast(iat, CLOCK_SKEW_MS) || !isEditor(editor)) return null
  if (typeof update !== "string" || !update) return null
  if (presence !== undefined && !isPresence(presence)) return null
  return {
    op,
    actor: actor as string,
    ...(by === undefined ? {} : { by: by as string }),
    name,
    iat,
    editor,
    update,
    ...(presence === undefined ? {} : { presence }),
  }
}
