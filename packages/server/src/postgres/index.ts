import {
  type Block,
  type BlockState,
  conversationBlock,
  DOC,
  judge,
  type LogEntry,
  type Message,
  type SnapshotAnswer,
  type SnapshotCall,
  type SyncBatch,
  toBase64,
} from "@netunolabs/relay-contract"
import { messageOf } from "../message.ts"
import {
  type Appended,
  assertAgents,
  HISTORY,
  MAX_REPEATABLE,
  REPEATABLE_MS,
  type RelayStore,
} from "../store.ts"
import {
  APPEND,
  CONVERSATION_STATE,
  DOC_STATE,
  ERASED_AT,
  ERASING_BLOCK,
  ERASING_DOC,
  ERASING_ROOM,
  KEEP,
  LOCK,
  MESSAGES,
  REPEATED,
  SET_AGENTS,
} from "./sql.ts"

export type { Appended, RelayStore } from "../store.ts"
export { schema } from "./schema.ts"

/** Returns the rows. `name` comes with the query that runs on every delivery: it is worth preparing. */
export type Query = (
  sql: string,
  params: unknown[],
  name?: string,
) => PromiseLike<readonly unknown[]>

export interface PostgresOptions {
  /** Outside a transaction. */
  query: Query
  /** Opens one, gives its queries to `work`, and commits only if `work` does not throw. */
  transaction<T>(work: (query: Query) => Promise<T>): Promise<T>
}

const MAX_SEQ = 2 ** 31 - 1

type StateRow = Omit<BlockState, "snapshot"> & {
  upto: number | null
  editor: number | null
  /** In bytes: the base64 of a large doc costs much more in the database than here. */
  data: Uint8Array | null
}

interface LockRow {
  room_at: number | null
  block_at: number | null
  last: number
}

function goneOf({ room_at, block_at }: LockRow) {
  if (room_at !== null)
    return { outcome: "gone", at: room_at, room: true } as const
  return block_at === null ? null : ({ outcome: "gone", at: block_at } as const)
}

async function firstOf<T>(query: Query, sql: string, params: unknown[]) {
  const [row] = await query(sql, params)
  if (!row)
    throw new Error("the database did not return the row it was asked for")
  return row as T
}

/** Holds the block until the end of the transaction, and creates it if nobody used it. */
async function lock(tx: Query, room: string, block: Block) {
  const row = await firstOf<LockRow>(tx, LOCK, [room, block])
  return { gone: goneOf(row), last: row.last }
}

/** Saves the entries that come after `last` and returns them, if it is still the last one. */
async function append(
  query: Query,
  { room, block, to, entries }: SyncBatch,
  last: number,
): Promise<LogEntry[] | null> {
  const fresh = entries.filter((e) => e.seq > last)
  const rows = fresh.map((e) => ({ ...e, message_id: messageOf(e)?.id }))
  const params = [room, block, last, to, JSON.stringify(rows)]
  const moved = await query(APPEND, params, "realtime_append")
  return moved.length ? fresh : null
}

const NO_TRANSACTION =
  "the block changed in the middle of a save: the `transaction` of postgresStore must open a " +
  "transaction, and give `work` the queries of the same connection"

type Known = Pick<LogEntry, "seq" | "at" | "actor">

/** What is already saved under the numbers that the batch repeats. */
async function repeated(
  tx: Query,
  { room, block, from, to }: SyncBatch,
  last: number,
) {
  if (from > last) return new Map<number, Known>()
  const rows = (await tx(REPEATED, [room, block, from, to])) as Known[]
  return new Map(rows.map((row) => [row.seq, row]))
}

class Postgres implements RelayStore {
  private readonly query: Query
  private readonly transaction: PostgresOptions["transaction"]

  constructor(options: PostgresOptions) {
    this.query = (...ask) => options.query(...ask)
    this.transaction = (work) => options.transaction(work)
  }

  append = async (batch: SyncBatch): Promise<Appended> => {
    const { room, block, from, to } = batch
    // Almost always the batch continues what is already here, and fits in one trip to the database.
    const next = await append(this.query, batch, from - 1)
    if (next) return { answer: { outcome: "stored", last: to }, fresh: next }
    return this.transaction(async (tx) => {
      const { gone, last } = await lock(tx, room, block)
      if (gone) return { answer: gone, fresh: [] }
      const known = await repeated(tx, batch, last)
      const answer = judge(batch, last, (seq) => known.get(seq))
      if (answer.outcome !== "stored" || to <= last)
        return { answer, fresh: [] }
      const fresh = await append(tx, batch, last)
      // A `stored` without the entries would make the room throw away what only it has.
      if (!fresh) throw new Error(NO_TRANSACTION)
      return { answer, fresh }
    })
  }

  sync = async (batch: SyncBatch) => (await this.append(batch)).answer

  snapshot = (call: SnapshotCall): Promise<SnapshotAnswer | null> => {
    const { room, upto, editor, data, text, version } = call
    return this.transaction(async (tx) => {
      const { gone, last } = await lock(tx, room, DOC)
      if (gone) return gone
      if (upto > last) return null
      const params = [room, upto, editor, data, JSON.stringify(text), version]
      await tx(KEEP, params)
      return { outcome: "stored" }
    })
  }

  state = async ({
    room,
    block,
  }: {
    room: string
    block: Block
  }): Promise<BlockState | null> => {
    const since = Date.now() - REPEATABLE_MS
    const recent = [HISTORY.rows, HISTORY.chars, since, MAX_REPEATABLE]
    const [found] = (await (block === DOC
      ? this.query(DOC_STATE, [room, block])
      : this.query(CONVERSATION_STATE, [room, block, ...recent]))) as StateRow[]
    if (!found) return null
    const { upto = null, editor, data, ...state } = found
    const isDrawn = upto !== null && data
    const snapshot = isDrawn
      ? { upto, data: toBase64(data), editor: editor ?? 0 }
      : null
    return { ...state, snapshot }
  }

  getMessages = async (
    room: string,
    conversation: string,
    { before = MAX_SEQ, max }: { before?: number; max?: number } = {},
  ): Promise<Message[]> => {
    const params = [room, conversationBlock(conversation), before, max ?? null]
    type Found = Pick<BlockState, "entries">
    const { entries } = await firstOf<Found>(this.query, MESSAGES, params)
    return entries.flatMap((entry) => messageOf(entry) ?? [])
  }

  setConversationAgents = async (
    room: string,
    conversation: string,
    agents: string[],
  ) => {
    assertAgents(agents)
    const params = [
      room,
      conversationBlock(conversation),
      JSON.stringify(agents),
    ]
    await this.query(SET_AGENTS, params)
  }

  deleteRoom = (room: string) =>
    this.transaction(async (tx) => {
      for (const sql of ERASING_ROOM) await tx(sql, [room])
    })

  deleteDoc = (room: string) => this.deleteBlock(room, DOC, ERASING_DOC)

  deleteConversation = (room: string, conversation: string) =>
    this.deleteBlock(room, conversationBlock(conversation))

  deletedAt = async (room: string, block?: Block) => {
    type Found = { at: number | null }
    const params = [room, block ?? null]
    return (await firstOf<Found>(this.query, ERASED_AT, params)).at
  }

  private deleteBlock(room: string, block: Block, more: string[] = []) {
    return this.transaction(async (tx) => {
      for (const sql of ERASING_BLOCK) await tx(sql, [room, block])
      for (const sql of more) await tx(sql, [room])
    })
  }
}

/** A store in the app's Postgres, in the tables of `schema`. It counts on `read committed`, the default. */
export const postgresStore = (options: PostgresOptions): RelayStore =>
  new Postgres(options)
