import { spawnSync } from "node:child_process"
import {
  globSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { parseArgs } from "node:util"
import { installInto } from "./app.ts"
import { NAMES, publicNames } from "./names.ts"
import { FILE, rootNotices } from "./notices.ts"
import { OUT, PACKAGES, type Package, RELAY, run } from "./packages.ts"

const SCRIPTS = join(import.meta.dirname, "..")
const say = (line: string) => process.stdout.write(`${line}\n`)

async function pack({ dir, tarball }: Package) {
  try {
    // The `prepack` of each one does the build.
    await run("pnpm", ["pack", "--out", tarball], { cwd: dir })
  } catch (e) {
    const { stdout, stderr } = e as { stdout?: string; stderr?: string }
    throw new Error(`could not pack ${dir}:\n${stdout}${stderr}`)
  }
  const kb = (statSync(tarball).size / 1000).toFixed(1)
  say(`${relative(process.cwd(), tarball)}  ${kb} kB`)
}

function check(app: string): number {
  const args = ["--test", ...globSync("tests/*.test.ts", { cwd: SCRIPTS })]
  const env = { ...process.env, RELAY_APP: app }
  const options = { cwd: SCRIPTS, env, stdio: "inherit" } as const
  return spawnSync(process.execPath, args, options).status ?? 1
}

const { values } = parseArgs({
  options: { names: { type: "boolean" }, notices: { type: "boolean" } },
})
const began = performance.now()
rmSync(OUT, { recursive: true, force: true })
await Promise.all(PACKAGES.map(pack))
if (values.notices) writeFileSync(join(RELAY, FILE), rootNotices())
// Outside the repository, where a dependency that nobody declared cannot be found by accident.
const app = realpathSync(mkdtempSync(join(tmpdir(), "relay-pack-")))
try {
  await installInto(app)
  if (values.names) {
    const names = JSON.stringify(await publicNames(app), null, 2)
    writeFileSync(NAMES, `${names}\n`)
  }
  process.exitCode = check(app)
} finally {
  rmSync(app, { recursive: true, force: true })
}
say(`[pack] ${((performance.now() - began) / 1000).toFixed(1)} s`)
