import assert from "node:assert/strict"
import { test } from "node:test"
import { carriedBy } from "../src/notices.ts"
import { PACKAGES, RELAY, run } from "../src/packages.ts"

/** A build leaves a few lines of these in a package. What they do with files and servers stays here. */
const TOOLS = /^(?:esbuild|rolldown|vite)@/

interface Installed {
  version: string
  dependencies?: Record<string, Installed>
}

/** What `pnpm audit --prod` asks about, as `name@version`: `pnpm list` picks with the same flag. */
async function audited(): Promise<Set<string>> {
  const args = ["list", "-r", "--prod", "--depth", "Infinity", "--json"]
  const { stdout } = await run("pnpm", args, {
    ...{ cwd: RELAY, maxBuffer: 32 * 1024 * 1024 },
  })
  const seen = new Set<string>()
  const add = ({ dependencies = {} }: Pick<Installed, "dependencies">) => {
    for (const [name, one] of Object.entries(dependencies)) {
      seen.add(`${name}@${one.version}`)
      add(one)
    }
  }
  for (const project of JSON.parse(stdout)) add(project)
  return seen
}

test("`just audit` sees every npm package whose code goes inside ours", async () => {
  const known = await audited()
  const carried = new Set(PACKAGES.flatMap(carriedBy))
  const hidden = [...carried].filter(
    (one) => !known.has(one) && !TOOLS.test(one),
  )
  assert.deepEqual(
    hidden.sort(),
    [],
    "Put them in the `dependencies` of a private package, like packages/inspect: `just audit` skips `devDependencies`.",
  )
})
