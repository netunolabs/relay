const KEEP_MS = 86_400_000

/** The edits the API already asked for: the same one, repeated, writes only once. */
export class Ops {
  private readonly sql: SqlStorage

  constructor(sql: SqlStorage) {
    this.sql = sql
  }

  seqOf(op: string): number | null {
    const [row] = this.sql
      .exec<{ seq: number }>("SELECT seq FROM ops WHERE op = ?", op)
      .toArray()
    return row?.seq ?? null
  }

  done(op: string, seq: number) {
    this.sql.exec(
      "INSERT INTO ops (op, seq, at) VALUES (?, ?, ?)",
      op,
      seq,
      Date.now(),
    )
  }

  prune() {
    this.sql.exec("DELETE FROM ops WHERE at < ?", Date.now() - KEEP_MS)
  }
}
