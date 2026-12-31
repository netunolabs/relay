import {
  type Block,
  fromBase64,
  type LogEntry,
  toBase64,
} from "@netunolabs/relay-contract"
import { messageOf } from "../conversation/store.ts"

type Row = {
  seq: number
  kind: string
  actor: string
  by_actor: string | null
  at: number
  binds: string | null
  data: ArrayBuffer
}

const COLUMNS = "seq, kind, actor, by_actor, at, binds, data"
const END = Number.MAX_SAFE_INTEGER

const entryOf = ({ by_actor: by, binds, data, ...row }: Row): LogEntry => ({
  ...row,
  by,
  binds: binds ? (JSON.parse(binds) as number[]) : null,
  data: toBase64(new Uint8Array(data)),
})

/** How much to read, from the end backwards. The characters are those of the base64. */
export interface Most {
  rows: number
  chars: number
}

/** The entries of each block, and who owns each clientID that ever passed through them. */
export class Lines {
  private readonly sql: SqlStorage

  constructor(sql: SqlStorage) {
    this.sql = sql
  }

  /** The number of the last one, or zero. */
  last(block: Block): number {
    const last = "SELECT max(seq) AS last FROM lines WHERE block = ?"
    return this.sql.exec<{ last: number | null }>(last, block).one().last ?? 0
  }

  find(block: Block, seq: number): Pick<LogEntry, "at" | "actor"> | null {
    const found = "SELECT at, actor FROM lines WHERE block = ? AND seq = ?"
    const [row] = this.sql
      .exec<{ at: number; actor: string }>(found, block, seq)
      .toArray()
    return row ?? null
  }

  insert(block: Block, entry: LogEntry) {
    const { seq, kind, actor, by, at, binds, data } = entry
    this.sql.exec(
      "INSERT INTO lines (block, seq, kind, actor, by_actor, at, binds, message, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      block,
      seq,
      kind,
      actor,
      by,
      at,
      binds && JSON.stringify(binds),
      messageOf(entry)?.id ?? null,
      fromBase64(data).buffer,
    )
    // The first to use a clientID owns it.
    for (const client of binds ?? [])
      this.sql.exec(
        "INSERT OR IGNORE INTO clients (block, client, actor) VALUES (?, ?, ?)",
        block,
        client,
        actor,
      )
  }

  after(block: Block, seq: number): LogEntry[] {
    const next = `SELECT ${COLUMNS} FROM lines WHERE block = ? AND seq > ? ORDER BY seq`
    return this.sql.exec<Row>(next, block, seq).toArray().map(entryOf)
  }

  /** The last ones, in order, up to either of the two limits. The newest always goes. */
  newest(block: Block, { rows, chars }: Most): LogEntry[] {
    const newest = `SELECT ${COLUMNS} FROM lines WHERE block = ? ORDER BY seq DESC LIMIT ?`
    return this.take(this.sql.exec<Row>(newest, block, rows), chars)
  }

  /** The last messages before a number, in the same way. */
  messages(block: Block, { rows, chars }: Most, before = END): LogEntry[] {
    const older = `SELECT ${COLUMNS} FROM lines WHERE block = ? AND seq < ? AND message IS NOT NULL ORDER BY seq DESC LIMIT ?`
    return this.take(this.sql.exec<Row>(older, block, before, rows), chars)
  }

  private take(rows: Iterable<Row>, maxChars: number): LogEntry[] {
    const taken: LogEntry[] = []
    let chars = 0
    for (const row of rows) {
      const entry = entryOf(row)
      chars += entry.data.length
      if (taken.length && chars > maxChars) break
      taken.push(entry)
    }
    return taken.reverse()
  }

  /**
   * The last messages before a number, since a given time: only the id, the number and whose
   * they are.
   */
  ids(block: Block, before: number, since: number, max: number) {
    const known =
      "SELECT message, seq, actor FROM lines WHERE block = ? AND seq < ? AND at >= ? AND message IS NOT NULL ORDER BY seq DESC LIMIT ?"
    return this.sql
      .exec<{ message: string; seq: number; actor: string }>(
        known,
        block,
        before,
        since,
        max,
      )
      .toArray()
      .reverse()
      .map((r): [string, number, string] => [r.message, r.seq, r.actor])
  }

  clients(block: Block): [number, string][] {
    const all =
      "SELECT client, actor FROM clients WHERE block = ? ORDER BY client"
    return this.sql
      .exec<{ client: number; actor: string }>(all, block)
      .toArray()
      .map((r) => [r.client, r.actor])
  }

  /** Removes the entries up to this one. The owner of each clientID stays known. */
  prune(block: Block, upto: number) {
    this.sql.exec("DELETE FROM lines WHERE block = ? AND seq <= ?", block, upto)
  }

  clear(block: Block) {
    this.sql.exec("DELETE FROM lines WHERE block = ?", block)
    this.sql.exec("DELETE FROM clients WHERE block = ?", block)
  }
}
