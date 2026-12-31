import type { PoolConfig } from "pg"
import { createSchema, openPool } from "./pg.ts"
import { PgAccess } from "./pg-access.ts"
import { createPgStore } from "./pg-store.ts"
import { PgTree } from "./pg-tree.ts"

/** Postgres with its tables. What `where` does not say comes from the libpq variables. */
export async function openDatabase(where?: PoolConfig) {
  const pool = openPool(where)
  await createSchema(pool)
  const [store, access] = [createPgStore(pool), new PgAccess(pool)]
  return { pool, store, access, tree: new PgTree(pool) }
}
