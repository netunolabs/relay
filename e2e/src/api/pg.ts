import { readFileSync } from "node:fs"
import { type Query, schema } from "@netunolabs/relay-server/postgres"
import pg from "pg"

export function openPool(where: pg.PoolConfig = {}): pg.Pool {
  const pool = new pg.Pool({
    ...where,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
    // Above the limit of the database: it only runs out when the connection is dead.
    query_timeout: 35_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    application_name: "relay-e2e-api",
  })
  // Without a listener, a connection that the server drops takes the process with it.
  pool.on("error", (error) => console.error(error.message))
  pool.on("connect", (client) => client.on("error", () => {}))
  return pool
}

/** The tables of the relay, and the ones that belong to this API only. */
export async function createSchema(pool: pg.Pool) {
  const own = readFileSync(new URL("schema.sql", import.meta.url), "utf8")
  // Without parameters, each file goes in one call, in a single transaction.
  for (const sql of [schema, own]) await pool.query(sql)
}

/** How the SDK queries through this driver. */
export const queryOf =
  (db: Pick<pg.Pool, "query">): Query =>
  async (text, values, name) =>
    (await db.query({ text, values, ...(name ? { name } : {}) })).rows

export async function transact<T>(
  pool: pg.Pool,
  work: (tx: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const tx = await pool.connect()
  try {
    await tx.query("begin")
    const out = await work(tx)
    await tx.query("commit")
    tx.release()
    return out
  } catch (e) {
    // A connection with an open transaction must not go back to the pool.
    tx.release(true)
    throw e
  }
}
