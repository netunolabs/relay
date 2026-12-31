import type { Migration } from "../room/meta.ts"

export const DOC_MIGRATIONS: readonly Migration[] = [
  (sql) => {
    sql.exec(
      "CREATE TABLE clients (client INTEGER PRIMARY KEY, actor TEXT NOT NULL, person TEXT NOT NULL, at INTEGER NOT NULL)",
    )
    sql.exec("CREATE INDEX clients_by_person ON clients (person, at)")
    sql.exec(
      "CREATE TABLE snapshot (part TEXT PRIMARY KEY, upto INTEGER NOT NULL, data BLOB NOT NULL) WITHOUT ROWID",
    )
    sql.exec(
      "CREATE TABLE ops (op TEXT PRIMARY KEY, seq INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID",
    )
  },
]
