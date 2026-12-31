import { PGlite, type Transaction } from "@electric-sql/pglite"
import { onTestFinished } from "vitest"
import { memoryStore } from "../src/memory.ts"
import {
  postgresStore,
  type Query,
  type RelayStore,
  schema,
} from "../src/postgres/index.ts"
import { ADDRESS, openReal } from "./real-postgres.ts"

type Watch = (...ask: Parameters<Query>) => void

// Starting a Postgres costs seconds of CPU: one per test file, outside the time limit of the tests.
const postgres = await PGlite.create()
const EMPTY = [...schema.matchAll(/exists (realtime_\w+)/g)]
  .map(([, table]) => `delete from ${table};`)
  .join("\n")

/** The database of an app, empty, with the tables of the relay. `watch` sees every query. */
export async function openPostgres(watch: Watch = () => {}) {
  const queryOf =
    (db: PGlite | Transaction): Query =>
    async (sql, params, name) => {
      watch(sql, params, name)
      return (await db.query(sql, params)).rows
    }
  await postgres.exec(schema + EMPTY)
  const store = postgresStore({
    query: queryOf(postgres),
    transaction: (work) => postgres.transaction((tx) => work(queryOf(tx))),
  })
  return { db: postgres, store }
}

async function realStore() {
  const { pool, store, close } = await openReal()
  onTestFinished(close)
  await pool.query(schema)
  return store
}

/** The stores of the package: a test that goes through here holds for all of them. */
export const STORES: [string, () => Promise<RelayStore>][] = [
  ["memoryStore", async () => memoryStore()],
  ["postgresStore", async () => (await openPostgres()).store],
]
if (ADDRESS) STORES.push(["postgresStore, with the real driver", realStore])
