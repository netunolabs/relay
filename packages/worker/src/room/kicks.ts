import { KICK_HOLD_MS } from "@netunolabs/relay-contract"

/** Who was kicked recently, and when. */
export class Kicks {
  protected readonly sql: SqlStorage

  constructor(sql: SqlStorage) {
    this.sql = sql
  }

  create() {
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS kicks (who TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID",
    )
  }

  kick(who: string[], at: number) {
    const newest =
      "INSERT INTO kicks (who, at) VALUES (?, ?) ON CONFLICT (who) DO UPDATE SET at = max(at, excluded.at)"
    for (const name of who) this.sql.exec(newest, name, at)
  }

  // A tie counts as kicked: the read and the kick can fall in the same millisecond.
  isKicked(names: string[], iat: number): boolean {
    const all = [...names, "*"]
    const found = `SELECT 1 FROM kicks WHERE who IN (${all.map(() => "?")}) AND at >= ?`
    return this.sql.exec(found, ...all, iat).toArray().length > 0
  }

  kicksHeldUntil(): number {
    const { at } = this.sql
      .exec<{ at: number | null }>("SELECT max(at) AS at FROM kicks")
      .one()
    return at === null ? 0 : at + KICK_HOLD_MS
  }

  prune(now = Date.now()) {
    this.sql.exec("DELETE FROM kicks WHERE at < ?", now - KICK_HOLD_MS)
  }
}
