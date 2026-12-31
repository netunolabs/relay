const META = "CREATE TABLE meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID"

// Frozen: a step that already ran in a room is not rewritten, it only gets another one after it.
const LISTS = {
  room: [
    "CREATE TABLE used (id TEXT PRIMARY KEY, until INTEGER NOT NULL) WITHOUT ROWID",
    "CREATE TABLE kicks (who TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID",
  ],
  guests: [
    "CREATE TABLE guests (who TEXT PRIMARY KEY, guest TEXT NOT NULL) WITHOUT ROWID",
  ],
  blocks: [
    "CREATE TABLE blocks (n INTEGER PRIMARY KEY, name TEXT NOT NULL)",
    "CREATE TABLE log (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, actor TEXT NOT NULL, by_actor TEXT, at INTEGER NOT NULL, binds TEXT, data BLOB NOT NULL)",
  ],
  doc: [
    "CREATE TABLE clients (client INTEGER PRIMARY KEY, actor TEXT NOT NULL, person TEXT NOT NULL, at INTEGER NOT NULL)",
    "CREATE INDEX clients_by_person ON clients (person, at)",
    "CREATE TABLE snapshot (part TEXT PRIMARY KEY, upto INTEGER NOT NULL, data BLOB NOT NULL) WITHOUT ROWID",
    "CREATE TABLE ops (op TEXT PRIMARY KEY, seq INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID",
  ],
  conversation: [
    "CREATE TABLE messages (conversation INTEGER NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, actor TEXT NOT NULL, PRIMARY KEY (conversation, id)) WITHOUT ROWID",
    "CREATE TABLE turns (conversation INTEGER NOT NULL, id TEXT NOT NULL, agent TEXT NOT NULL, by_actor TEXT NOT NULL, reply_to TEXT NOT NULL, at INTEGER NOT NULL, parts TEXT NOT NULL, cursor TEXT, marked TEXT, PRIMARY KEY (conversation, id))",
    "CREATE TABLE calls (conversation INTEGER NOT NULL, agent TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, actor TEXT NOT NULL, by_actor TEXT, iat INTEGER NOT NULL, at INTEGER NOT NULL, turn TEXT, revoked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (conversation, agent, seq)) WITHOUT ROWID",
  ],
}

type List = keyof typeof LISTS
const EVERY = Object.keys(LISTS) as List[]

/** The tables of the first version, with every list or only some. */
export const tablesOf = (...lists: List[]): string[] => [
  META,
  ...lists.flatMap((list) => LISTS[list]),
]
export const TABLES = tablesOf(...EVERY)

const versionsIn = (lists: List[]) =>
  Object.fromEntries(lists.map((list) => [`schema:${list}`, 1]))
export const VERSIONS = versionsIn(EVERY)

/** Creates these lists on the disk of a sleeping room, with the notes it would have. */
export function lay(
  sql: SqlStorage,
  room: string,
  { lists = EVERY, notes = {} }: { lists?: List[]; notes?: object } = {},
) {
  for (const statement of tablesOf(...lists)) sql.exec(statement)
  const meta = { room, ...versionsIn(lists), ...notes }
  for (const [k, v] of Object.entries(meta))
    sql.exec("INSERT INTO meta (k, v) VALUES (?, ?)", k, v)
}

/** What the tables of an object became, in alphabetical order. */
export const shapeOf = (sql: SqlStorage): string[] =>
  sql
    .exec<{ name: string; sql: string | null }>(
      "SELECT name, sql FROM sqlite_master",
    )
    .toArray()
    .filter((t) => !/^(_cf|sqlite)/.test(t.name))
    .map((t) => t.sql?.replace("IF NOT EXISTS ", "") ?? "")
    .sort()

export const versionsOf = (sql: SqlStorage): Record<string, number> => {
  const all = "SELECT k, v FROM meta WHERE k LIKE 'schema:%'"
  const rows = sql.exec<{ k: string; v: number }>(all).toArray()
  return Object.fromEntries(rows.map(({ k, v }) => [k, v]))
}
