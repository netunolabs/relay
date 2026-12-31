import pg from "pg"
import {
  postgresStore,
  type Query,
  type RelayStore,
} from "../src/postgres/index.ts"

/** A real Postgres, which the CI has: PGlite serves everything in a single session. */
export const { RELAY_E2E_DB: ADDRESS } = process.env

export interface RealPostgres {
  pool: pg.Pool
  store: RelayStore
  close(): Promise<void>
}

/** A namespace only for this test, still with no tables. */
export async function openReal(max = 4): Promise<RealPostgres> {
  const space = `realtime_test_${crypto.randomUUID().slice(0, 8)}`
  const pool = new pg.Pool({
    ...{ connectionString: ADDRESS, max },
    options: `-c search_path=${space}`,
  })
  const queryOf =
    (db: pg.Pool | pg.PoolClient): Query =>
    async (text, values, name) =>
      (await db.query({ text, values, ...(name ? { name } : {}) })).rows
  const store = postgresStore({
    query: queryOf(pool),
    transaction: async (work) => {
      const tx = await pool.connect()
      try {
        await tx.query("begin")
        const out = await work(queryOf(tx))
        await tx.query("commit")
        return out
      } catch (e) {
        await tx.query("rollback")
        throw e
      } finally {
        tx.release()
      }
    },
  })
  await pool.query(`create schema ${space}`)
  return {
    ...{ pool, store },
    async close() {
      await pool.query(`drop schema ${space} cascade`)
      await pool.end()
    },
  }
}
