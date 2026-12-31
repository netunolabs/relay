import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseConfig, type RelayConfig } from "../../config.ts"
import { Problem } from "../../problem.ts"

const FILE = "netuno-relay.json"

export const hasConfig = (root = process.cwd()): boolean =>
  existsSync(join(root, FILE))

/** The relay described by the folder where the command runs. */
export function configHere(root = process.cwd()): RelayConfig {
  if (hasConfig(root))
    return parseConfig(readFileSync(join(root, FILE), "utf8"))
  throw new Problem(
    `there is no ${FILE} in ${root}: run it in the folder that has the one of the live relay`,
  )
}
