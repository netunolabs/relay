import {
  type Block,
  DOC,
  type LogEntry,
  type Message,
  REALTIME,
  type SnapshotCall,
  type SyncBatch,
  toBase64,
} from "@netunolabs/relay-contract"

export const CONVERSATION = "check"

/** Who writes what the check saves. */
export interface Cast {
  people: readonly [string, string]
  agent: string
}

export const CAST: Cast = {
  people: ["user:check-0", "user:check-1"],
  agent: "agent:check",
}

// Yjs picks random 32-bit clientIDs, unsigned: a Postgres `integer` cannot hold them.
const FIRST_CLIENT = 4_000_000_000

const encoder = new TextEncoder()
const base64Of = (value: unknown) =>
  toBase64(encoder.encode(JSON.stringify(value)))

/** An integer in the Yjs format: 7 bits per byte, from the lowest to the highest. */
function varint(n: number): number[] {
  const bytes: number[] = []
  let rest = n
  for (; rest > 127; rest = Math.floor(rest / 128))
    bytes.push((rest % 128) | 128)
  return [...bytes, rest]
}

/** A Yjs update that creates the text `check`. The format is here so that the check does not need Yjs. */
export function updateOf(client: number, text: string): string {
  const name = encoder.encode(CONVERSATION)
  const said = encoder.encode(text)
  // One client, one item, at the root, of type text. At the end, nothing deleted.
  const head = [1, 1, ...varint(client), 0, 4, 1, ...varint(name.length)]
  const parts = [head, name, varint(said.length), said, [0]]
  const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  return toBase64(bytes)
}

export const clientOf = (seq: number) => FIRST_CLIENT + seq
const ownerOf = (seq: number, { people: [even, odd] }: Cast) =>
  seq % 2 ? odd : even

/** An edit of the doc. Each one comes from a new tab, with its own clientID. */
export const edit = (seq: number, since: number, cast = CAST): LogEntry => ({
  ...{ seq, kind: "update", actor: ownerOf(seq, cast), by: null },
  ...{ at: since + seq, binds: [clientOf(seq)] },
  data: updateOf(clientOf(seq), `line ${seq} café 🚀`),
})

/**
 * A doc as the room saves it: the room itself writes in it, the editor version is an entry, and a tab
 * brings its clientID only in the first edit.
 */
export function realEdits(since: number, cast = CAST): LogEntry[] {
  const changes: Partial<LogEntry>[] = [
    { actor: REALTIME },
    { actor: REALTIME, binds: null },
    { kind: "editor", binds: null, data: toBase64(encoder.encode("1")) },
    { binds: [clientOf(4), clientOf(40)] },
    { binds: null },
    { actor: cast.agent, by: ownerOf(1, cast) },
  ]
  return changes.map((change, i) => ({
    ...edit(i + 1, since, cast),
    ...change,
  }))
}

export const idOf = (seq: number) => `check-${seq}`

/** The message that a person sent. */
export function questionOf(seq: number, by: string, at: number, text: string) {
  const parts: Message["parts"] = [{ type: "text", text }]
  const status = "done" as const
  return { id: idOf(seq), seq, actor: by, by: null, at, parts, status }
}

/** An entry of a conversation: the even ones are from an agent. */
export function post(seq: number, at: number, cast = CAST): LogEntry {
  const text = `message ${seq} café 🚀`
  const owner = ownerOf(seq, cast)
  const { id, parts, status } = questionOf(seq, owner, at, text)
  const isAgent = seq % 2 === 0
  return {
    ...{ seq, kind: "message", at, binds: null },
    actor: isAgent ? cast.agent : owner,
    by: isAgent ? owner : null,
    data: base64Of({ id, parts, status }),
  }
}

/** Entries of a block, by the people of the check. */
export const entriesOf = (
  { since, cast }: { since: number; cast: Cast },
  block: Block,
  from: number,
  to: number,
): LogEntry[] =>
  range(from, to).map((seq) =>
    block === DOC ? edit(seq, since, cast) : post(seq, since + seq, cast),
  )

/** The answer that someone stopped, as the room saves it. */
export const stopped = (turn: string, agent: string, by: string): LogEntry => ({
  ...{ seq: 1, kind: "message", actor: agent, by, at: Date.now() },
  ...{ binds: null },
  data: base64Of({
    ...{ id: turn, status: "stopped", stoppedBy: by },
    parts: [{ type: "text", text: "stopped here" }],
  }),
})

export function batchOf(
  room: string,
  block: Block,
  entries: LogEntry[],
): SyncBatch {
  const [from, to] = [entries[0]?.seq ?? 0, entries.at(-1)?.seq ?? 0]
  return { room, block, from, to, entries }
}

export const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

export const drawing = (
  room: string,
  upto: number,
  change: Partial<SnapshotCall> = {},
): SnapshotCall => ({
  ...{ room, upto, editor: 1, version: false },
  data: updateOf(clientOf(upto), `snapshot ${upto}`),
  text: { [CONVERSATION]: `snapshot ${upto} café 🚀` },
  ...change,
})
