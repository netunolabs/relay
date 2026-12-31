import type { Migration } from "../room/meta.ts"

export const ARCHIVE_MIGRATIONS: readonly Migration[] = [
  (sql) => {
    // `erased_at` stays forever, and is all that is left of a deleted block.
    sql.exec(
      "CREATE TABLE blocks (block TEXT PRIMARY KEY, agents TEXT NOT NULL DEFAULT '[]', erased_at INTEGER) WITHOUT ROWID",
    )
    // `data` comes last: reading the other columns does not go through the content.
    sql.exec(
      "CREATE TABLE lines (block TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, by_actor TEXT, at INTEGER NOT NULL, binds TEXT, message TEXT, data BLOB NOT NULL, PRIMARY KEY (block, seq)) WITHOUT ROWID",
    )
    sql.exec(
      "CREATE TABLE clients (block TEXT NOT NULL, client INTEGER NOT NULL, actor TEXT NOT NULL, PRIMARY KEY (block, client)) WITHOUT ROWID",
    )
    sql.exec(
      "CREATE TABLE snapshot (part INTEGER PRIMARY KEY, upto INTEGER NOT NULL, editor INTEGER NOT NULL, data BLOB NOT NULL)",
    )
  },
]
