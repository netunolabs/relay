import { randomBytes } from "node:crypto"
import type { Mode } from "@netunolabs/relay/config"
import { Api } from "./api/api.ts"
import { openDatabase } from "./api/database.ts"
import { BucketMeter } from "./api/meter.ts"
import { HANDLER } from "./api/routes.ts"
import { Backstage } from "./backstage.ts"
import { type Stack, startStack } from "./stack.ts"

export interface Local {
  stack: Stack
  backstage: Backstage
  stop(): Promise<void>
}

/**
 * The relay on this port and the reference API on the next, with keys of their own. The API
 * keeps everything in memory, or in the Postgres of `RELAY_E2E_DB`.
 */
export async function startLocal(
  port: number,
  options: { mode?: Mode; origins?: string[]; log?: string } = {},
): Promise<Local> {
  const { mode = "api" } = options
  const { RELAY_E2E_DB: at } = process.env
  const db = at ? await openDatabase({ connectionString: at }) : null
  const url = `http://127.0.0.1:${port + 1}`
  const handlerUrl = `${url}${HANDLER}`
  const vars = { DEBUG: "1" }
  const stack = await startStack(port, { ...options, handlerUrl, vars })
  const adminSecret = randomBytes(32).toString("base64url")
  const keys = { ...stack, mode, relayUrl: stack.url, adminSecret }
  const meter = new BucketMeter(db ? { pool: db.pool } : {})
  const api = await new Api({ ...keys, ...db, meter }).listen(port + 1)
  return {
    stack,
    backstage: new Backstage({ ...keys, url }),
    stop: async () => {
      await api.close()
      await stack.stop()
      await db?.pool.end()
    },
  }
}
