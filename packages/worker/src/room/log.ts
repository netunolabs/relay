import { fromBase64, type LogEntry, toBase64 } from "@netunolabs/relay-contract"
import type { Notes } from "./meta.ts"

export interface Author {
  sub: string
  by?: string
}

type Row = {
  id: number
  kind: string
  actor: string
  by_actor: string | null
  at: number
  binds: string | null
  data: ArrayBuffer
}

const COLUMNS = "id, kind, actor, by_actor, at, binds, data"
// One table for every block: the number of the block in the high part, the number of the entry in
// the low part.
const LINES = 2 ** 32
const DAY = 86_400_000
const today = () => Math.floor(Date.now() / DAY)

// SQLite takes an ArrayBuffer, and a Uint8Array may be only a window of a larger one.
const blob = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer

export const createLog = (sql: SqlStorage) =>
  sql.exec(
    "CREATE TABLE log (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, actor TEXT NOT NULL, by_actor TEXT, at INTEGER NOT NULL, binds TEXT, data BLOB NOT NULL)",
  )

const entryOf = (r: Row): LogEntry => ({
  seq: r.id % LINES,
  kind: r.kind,
  actor: r.actor,
  by: r.by_actor,
  at: r.at,
  binds: r.binds ? (JSON.parse(r.binds) as number[]) : null,
  data: toBase64(new Uint8Array(r.data)),
})

/** The log of a block, which is also the queue of what is left to deliver. */
export class Log {
  seq = 0
  private day = 0
  private spent = 0
  private readonly sql: SqlStorage
  private readonly notes: Notes
  private readonly base: number
  private readonly end: number

  constructor(sql: SqlStorage, notes: Notes, block: number) {
    this.sql = sql
    this.notes = notes
    this.base = block * LINES
    this.end = this.base + LINES
  }

  /** Returns a function that takes the count back to where it is now. */
  mark(): () => void {
    const { seq, day, spent } = this
    return () => {
      ;[this.seq, this.day, this.spent] = [seq, day, spent]
    }
  }

  /** Comes back from disk, and returns up to which entry the API confirmed. */
  restore(): number {
    // Before the first delivery, or in data from old code, the confirmation is kept apart.
    const [day, bytes, upto, acked = this.notes.get("acked", 0)] = JSON.parse(
      this.notes.get("spent", "[0,0,0]"),
    ) as [number, number, number, number?]
    const [top] = this.last(1)
    this.seq = Math.max(top?.seq ?? 0, acked)
    this.day = today()
    // The sum is only saved on delivery: what was written after it is in the log.
    const { since } = this.sql
      .exec<{ since: number }>(
        "SELECT total(length(data)) AS since FROM log WHERE id > ? AND id < ? AND at >= ?",
        this.base + upto,
        this.end,
        this.day * DAY,
      )
      .one()
    this.spent = (day === this.day ? bytes : 0) + since
    return acked
  }

  append(
    kind: string,
    author: Author,
    data: Uint8Array | string,
    binds: number[] = [],
    at = Date.now(),
  ): LogEntry["seq"] {
    const bytes =
      typeof data === "string" ? new TextEncoder().encode(data) : data
    const seq = this.seq + 1
    this.write(
      seq,
      kind,
      author.sub,
      author.by ?? null,
      at,
      binds.length ? JSON.stringify(binds) : null,
      blob(bytes),
    )
    this.seq = seq
    this.spend(bytes.byteLength)
    return seq
  }

  /** An entry the API already has, when a cold room comes back. */
  insert(e: LogEntry) {
    const binds = e.binds ? JSON.stringify(e.binds) : null
    const data = blob(fromBase64(e.data))
    this.write(e.seq, e.kind, e.actor, e.by, e.at, binds, data)
  }

  private write(seq: number, ...row: SqlStorageValue[]) {
    this.sql.exec(
      `INSERT INTO log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      this.base + seq,
      ...row,
    )
  }

  /** The next entries after this one, up to either of the two limits. The first always goes. */
  after(seq: number, maxRows: number, maxBytes: number): LogEntry[] {
    const batch: LogEntry[] = []
    let bytes = 0
    const rows = this.sql.exec<Row>(
      `SELECT ${COLUMNS} FROM log WHERE id > ? AND id < ? ORDER BY id LIMIT ?`,
      this.base + seq,
      this.end,
      maxRows,
    )
    for (const row of rows) {
      bytes += row.data.byteLength
      if (batch.length && bytes > maxBytes) break
      batch.push(entryOf(row))
    }
    return batch
  }

  /**
   * The last entries between two numbers, up to either of the two limits. The newest always
   * goes.
   */
  last(
    maxRows: number,
    maxBytes = Infinity,
    { after = 0, before = LINES } = {},
  ): LogEntry[] {
    const newest = `SELECT ${COLUMNS} FROM log WHERE id > ? AND id < ? ORDER BY id DESC LIMIT ?`
    const from = this.base + after
    const to = this.base + Math.min(before, LINES)
    const entries: LogEntry[] = []
    let bytes = 0
    for (const row of this.sql.exec<Row>(newest, from, to, maxRows)) {
      bytes += row.data.byteLength
      if (entries.length && bytes > maxBytes) break
      entries.push(entryOf(row))
    }
    return entries.reverse()
  }

  /** How much the entries after this one weigh, with `each` more for every one of them. */
  bytesAfter(seq: number, each = 0): number {
    const sum =
      "SELECT total(length(data) + ?) AS bytes FROM log WHERE id > ? AND id < ?"
    const { base, end } = this
    return this.sql.exec<{ bytes: number }>(sum, each, base + seq, end).one()
      .bytes
  }

  /** What the entries of this kind carry, after this one and in order. */
  *dataAfter(seq: number, kind: string): Generator<Uint8Array> {
    const rows = this.sql.exec<{ data: ArrayBuffer }>(
      "SELECT data FROM log WHERE id > ? AND id < ? AND kind = ? ORDER BY id",
      this.base + seq,
      this.end,
      kind,
    )
    for (const { data } of rows) yield new Uint8Array(data)
  }

  /** The last entry of this kind that someone wrote after this one, not counting the room's own. */
  lastBySomeone(seq: number, kind: string): { seq: number; at: number } | null {
    const last =
      "SELECT id, at FROM log WHERE id > ? AND id < ? AND kind = ? AND actor NOT LIKE 'system:%' ORDER BY id DESC LIMIT 1"
    const { base, end } = this
    const [row] = this.sql
      .exec<{ id: number; at: number }>(last, base + seq, end, kind)
      .toArray()
    return row ? { seq: row.id - base, at: row.at } : null
  }

  /** The time an entry was saved with. */
  timeOf(seq: number): number {
    const found = "SELECT at FROM log WHERE id = ?"
    return this.sql.exec<{ at: number }>(found, this.base + seq).one().at
  }

  // Deleting many rows at once freezes the room. Returns whether there may be more.
  prune(upto: number, maxRows: number): boolean {
    const old =
      "DELETE FROM log WHERE id IN (SELECT id FROM log WHERE id > ? AND id <= ? ORDER BY id LIMIT ?) RETURNING 1"
    const { base } = this
    const gone = this.sql.exec(old, base, base + upto, maxRows).toArray()
    return gone.length === maxRows
  }

  clear() {
    const all = "DELETE FROM log WHERE id > ? AND id < ?"
    this.sql.exec(all, this.base, this.end)
    this.seq = 0
  }

  /** The time of the oldest entry after this one, if there is any. */
  oldestAfter(seq: number): number | null {
    const next =
      "SELECT at FROM log WHERE id > ? AND id < ? ORDER BY id LIMIT 1"
    const { base, end } = this
    const [row] = this.sql.exec<{ at: number }>(next, base + seq, end).toArray()
    return row?.at ?? null
  }

  /** How long it has been waiting. */
  ageAfter(seq: number): number {
    const at = this.oldestAfter(seq)
    return at === null ? 0 : Math.max(0, Date.now() - at)
  }

  private spend(bytes: number) {
    if (today() !== this.day) this.spent = 0
    this.day = today()
    this.spent += bytes
  }

  /** How much was written today, in bytes. */
  spentToday(): number {
    return this.day === today() ? this.spent : 0
  }

  /**
   * In a single note, because Cloudflare charges for each one, and this is saved on every
   * delivery.
   */
  save(acked: number) {
    const { day, spent, seq } = this
    this.notes.set("spent", JSON.stringify([day, spent, seq, acked]))
  }
}
