import type { BlockState } from "@netunolabs/relay-server"
import { postgresStore } from "@netunolabs/relay-server/postgres"
import type pg from "pg"
import { queryOf, transact } from "./pg.ts"
import { TOTALS, WHOLE, WIPE } from "./pg-sql.ts"
import type { Kept, Store, Total } from "./store.ts"

interface WholeRow
  extends Pick<BlockState, "last" | "entries" | "clients">,
    Pick<Kept, "versions"> {
  upto: number
  editor: number
  data: Buffer | null
  text: Kept["text"] | null
}

export const createPgStore = (pool: pg.Pool): Store => ({
  ...postgresStore({
    query: queryOf(pool),
    transaction: (work) => transact(pool, (tx) => work(queryOf(tx))),
  }),

  async claim(turn) {
    const { rowCount } = await pool.query(
      "insert into turns (id) values ($1) on conflict do nothing",
      [turn],
    )
    return rowCount === 1
  },

  async block(room, block) {
    const { rows } = await pool.query<WholeRow>(WHOLE, [room, block])
    const [found] = rows
    if (!found) throw new Error("the database did not answer")
    const { last, entries, clients, versions } = found
    const { upto, editor, data, text } = found
    return {
      last,
      rows: new Map(entries.map((e) => [e.seq, e])),
      snapshot: data && { upto, data: data.toString("base64"), editor },
      text: text ?? {},
      versions,
      clients: new Map(clients),
    }
  },

  async totals(prefix) {
    // Without fresh statistics, the count follows the index and reads the table row by row.
    await pool.query("analyze realtime_entries")
    const { rows } = await pool.query<Total>(TOTALS, [prefix])
    return rows
  },

  async wipe() {
    await pool.query(WIPE)
  },
})
