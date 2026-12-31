export type Migration = (sql: SqlStorage) => void

/** Values by name, on the room's disk. */
export interface Notes {
  get<T extends SqlStorageValue>(k: string, fallback: T): T
  set(k: string, v: SqlStorageValue): void
}

/** What the room knows about itself, and the version of its tables. */
export class Meta implements Notes {
  private readonly sql: SqlStorage

  constructor(sql: SqlStorage) {
    this.sql = sql
  }

  /** A room that nobody used, or that was deleted, has no tables at all. */
  get exists(): boolean {
    const found = "SELECT 1 FROM sqlite_master WHERE name = 'meta'"
    return this.sql.exec(found).toArray().length > 0
  }

  get<T extends SqlStorageValue>(k: string, fallback: T): T {
    const [row] = this.sql
      .exec<{ v: T }>("SELECT v FROM meta WHERE k = ?", k)
      .toArray()
    return row ? row.v : fallback
  }

  set(k: string, v: SqlStorageValue) {
    this.sql.exec(
      "INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
      k,
      v,
    )
  }

  /** The notes of a block, which go away with it. */
  of(n: number): Notes {
    return {
      get: (k, fallback) => this.get(`${n}.${k}`, fallback),
      set: (k, v) => this.set(`${n}.${k}`, v),
    }
  }

  forget(n: number) {
    this.sql.exec("DELETE FROM meta WHERE k GLOB ?", `${n}.*`)
  }

  // Forward only. After a rollback, a migrated room keeps the new version: the schema only gains
  // things, and the old code lives with them.
  migrate(lists: Record<string, readonly Migration[]>) {
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID",
    )
    for (const [name, steps] of Object.entries(lists)) {
      const from = this.get(`schema:${name}`, 0)
      if (from >= steps.length) continue
      for (const step of steps.slice(from)) step(this.sql)
      this.set(`schema:${name}`, steps.length)
    }
  }
}
