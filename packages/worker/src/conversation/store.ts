import {
  fromBase64,
  type LogEntry,
  type Message,
  type Part,
  type SavedMessage,
  type Turn,
} from "@netunolabs/relay-contract"
import type { Migration } from "../room/meta.ts"

export const KIND = "message"

export const CONVERSATION_MIGRATIONS: readonly Migration[] = [
  (sql) => {
    sql.exec(
      "CREATE TABLE messages (conversation INTEGER NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, actor TEXT NOT NULL, PRIMARY KEY (conversation, id)) WITHOUT ROWID",
    )
    // In `marked`, the parts at the last mark, only when the answer is already past it.
    sql.exec(
      "CREATE TABLE turns (conversation INTEGER NOT NULL, id TEXT NOT NULL, agent TEXT NOT NULL, by_actor TEXT NOT NULL, reply_to TEXT NOT NULL, at INTEGER NOT NULL, parts TEXT NOT NULL, cursor TEXT, marked TEXT, PRIMARY KEY (conversation, id))",
    )
    // Without `turn`, it is waiting. `iat` tells whether a kick reaches it.
    sql.exec(
      "CREATE TABLE calls (conversation INTEGER NOT NULL, agent TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, actor TEXT NOT NULL, by_actor TEXT, iat INTEGER NOT NULL, at INTEGER NOT NULL, turn TEXT, revoked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (conversation, agent, seq)) WITHOUT ROWID",
    )
  },
]

type TurnRow = {
  id: string
  agent: string
  by_actor: string
  reply_to: string
  at: number
  parts: string
  cursor: string | null
  marked: string | null
}

/** Where the API can continue an answer from, and what it had said by then. */
export interface Mark {
  cursor: string
  parts: Part[]
}

/** An answer that stopped midway. */
export interface Unfinished {
  turn: Turn
  mark: Mark | null
}

/** An entry of a kind this version does not know is not a message. */
export function messageOf(entry: LogEntry): Message | null {
  const { kind, seq, actor, by, at, data } = entry
  if (kind !== KIND) return null
  const text = new TextDecoder().decode(fromBase64(data))
  return { ...(JSON.parse(text) as SavedMessage), seq, actor, by, at }
}

/** The ids already used in a conversation and, while an agent writes, what it has said so far. */
export class Store {
  private readonly sql: SqlStorage
  private readonly conversation: number

  constructor(sql: SqlStorage, conversation: number) {
    this.sql = sql
    this.conversation = conversation
  }

  /** The message that already used this id: its number, and whose it is. */
  find(id: string): { seq: number; actor: string } | null {
    const found =
      "SELECT seq, actor FROM messages WHERE conversation = ? AND id = ?"
    const [row] = this.sql
      .exec<{ seq: number; actor: string }>(found, this.conversation, id)
      .toArray()
    return row ?? null
  }

  claim(id: string, seq: number, actor: string) {
    const insert =
      "INSERT OR IGNORE INTO messages (conversation, id, seq, actor) VALUES (?, ?, ?, ?)"
    this.sql.exec(insert, this.conversation, id, seq, actor)
  }

  begin({ id, agent, by, replyTo, at, parts }: Turn) {
    this.sql.exec(
      "INSERT INTO turns (conversation, id, agent, by_actor, reply_to, at, parts) VALUES (?, ?, ?, ?, ?, ?, ?)",
      this.conversation,
      id,
      agent,
      by,
      replyTo,
      at,
      JSON.stringify(parts),
    )
  }

  save({ id, parts }: Turn, mark: Mark | null) {
    const update =
      "UPDATE turns SET parts = ?, cursor = ?, marked = ? WHERE conversation = ? AND id = ?"
    const isPast = mark !== null && mark.parts !== parts
    const marked = isPast ? JSON.stringify(mark.parts) : null
    const cursor = mark?.cursor ?? null
    this.sql.exec(
      update,
      JSON.stringify(parts),
      cursor,
      marked,
      this.conversation,
      id,
    )
  }

  end(id: string) {
    this.sql.exec(
      "DELETE FROM turns WHERE conversation = ? AND id = ?",
      this.conversation,
      id,
    )
  }

  unfinished(): Unfinished[] {
    const left = "SELECT * FROM turns WHERE conversation = ? ORDER BY at, id"
    return this.sql
      .exec<TurnRow>(left, this.conversation)
      .toArray()
      .map(({ by_actor: by, reply_to: replyTo, cursor, marked, ...row }) => {
        const { id, agent, at } = row
        const parts = JSON.parse(row.parts) as Part[]
        const atMark = marked === null ? parts : (JSON.parse(marked) as Part[])
        return {
          turn: { id, agent, by, replyTo, at, v: 0, parts },
          mark: cursor === null ? null : { cursor, parts: atMark },
        }
      })
  }

  /** The id of this agent's last answer. The messages the API sends for it do not count. */
  lastAnswerOf(agent: string): string | null {
    const last =
      "SELECT id FROM messages WHERE conversation = ? AND actor = ? AND id GLOB 'turn.*' ORDER BY seq DESC LIMIT 1"
    const [row] = this.sql
      .exec<{ id: string }>(last, this.conversation, agent)
      .toArray()
    return row?.id ?? null
  }

  clear() {
    this.sql.exec(
      "DELETE FROM messages WHERE conversation = ?",
      this.conversation,
    )
    this.sql.exec("DELETE FROM turns WHERE conversation = ?", this.conversation)
  }
}
