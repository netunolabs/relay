import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { RelayConfig } from "./config.ts"
import { type WranglerConfig, wranglerOf } from "./wrangler.ts"

const CODE = "index.js"
// In the package, the build leaves the Worker next to this file. In the repository, only its source exists.
const BUILT = join(import.meta.dirname, "worker")
const isBuilt = existsSync(join(BUILT, CODE))

/** The folder of the Worker that this package runs and deploys. */
export const WORKER = isBuilt
  ? BUILT
  : join(import.meta.dirname, "../../worker")

export function wranglerFor(config: RelayConfig): WranglerConfig {
  const text = readFileSync(join(WORKER, "wrangler.jsonc"), "utf8")
  return wranglerOf({ text, dir: WORKER }, config)
}

/** The Worker in a single file, as `workerd` reads it. */
export async function workerCode(): Promise<string> {
  if (isBuilt) return readFileSync(join(BUILT, CODE), "utf8")
  const { compile } = await import("./compile.ts")
  return compile()
}
