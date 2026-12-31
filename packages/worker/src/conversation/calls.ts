import { personOf, type Waiting } from "@netunolabs/relay-contract"
import type { Author } from "../room/log.ts"

/** A message that calls an agent. */
export interface Call extends Author {
  agent: string
  /** The number and the id of the message. */
  seq: number
  id: string
  /** When the API read the permission of whoever sent it. */
  iat: number
  /** Since when it has been waiting. */
  at: number
  /** Whoever sent it, or the agent, lost access when it was already in an answer. */
  revoked: boolean
}

type Row = {
  agent: string
  seq: number
  id: string
  actor: string
  by_actor: string | null
  iat: number
  at: number
  revoked: number
}

const COLUMNS = "agent, seq, id, actor, by_actor, iat, at"

const callOf = ({ actor: sub, by_actor: by, revoked, ...row }: Row): Call => ({
  ...row,
  ...{ sub, revoked: revoked === 1 },
  ...(by === null ? {} : { by }),
})

/** What a screen sees of a waiting call. */
export const waitingOf = (call: Call): Waiting => ({
  id: call.id,
  agent: call.agent,
  by: personOf(call),
})

/**
 * The calls to the agents of a conversation: waiting, or in an answer. The disk is what counts:
 * after each transaction, `refresh` reads back the waiting ones.
 */
export class Calls {
  /** In the order of the conversation. */
  waiting: readonly Call[] = []
  private readonly sql: SqlStorage
  private readonly conversation: number

  constructor(sql: SqlStorage, conversation: number) {
    this.sql = sql
    this.conversation = conversation
  }

  refresh() {
    this.waiting = this.select("turn IS NULL")
  }

  /** The ones this answer serves. */
  in(turn: string): Call[] {
    return this.select("turn = ?", turn)
  }

  private select(where: string, ...params: string[]): Call[] {
    const some = `SELECT ${COLUMNS}, revoked FROM calls WHERE conversation = ? AND ${where} ORDER BY seq, agent`
    return this.sql
      .exec<Row>(some, this.conversation, ...params)
      .toArray()
      .map(callOf)
  }

  add(calls: readonly Call[]) {
    const insert = `INSERT INTO calls (conversation, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    for (const { agent, seq, id, sub, by = null, iat, at } of calls)
      this.sql.exec(insert, this.conversation, agent, seq, id, sub, by, iat, at)
  }

  /** They leave the queue for an answer or, without one, go back to the queue. */
  move(calls: readonly Call[], turn: string | null) {
    const update =
      "UPDATE calls SET turn = ? WHERE conversation = ? AND agent = ? AND seq = ?"
    for (const { agent, seq } of calls)
      this.sql.exec(update, turn, this.conversation, agent, seq)
  }

  revoke(calls: readonly Call[]) {
    const update =
      "UPDATE calls SET revoked = 1 WHERE conversation = ? AND agent = ? AND seq = ?"
    for (const { agent, seq } of calls)
      this.sql.exec(update, this.conversation, agent, seq)
  }

  remove(calls: readonly Call[]) {
    const gone =
      "DELETE FROM calls WHERE conversation = ? AND agent = ? AND seq = ?"
    for (const { agent, seq } of calls)
      this.sql.exec(gone, this.conversation, agent, seq)
  }

  clear() {
    this.sql.exec("DELETE FROM calls WHERE conversation = ?", this.conversation)
    this.waiting = []
  }
}
