import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { installInto } from "./app.ts"
import {
  commandsIn,
  flagsIn,
  type Lines,
  wrongCommands,
} from "./docs/commands.ts"
import { badConfigs } from "./docs/configs.ts"
import { brokenLinks } from "./docs/links.ts"
import { unknownNames } from "./docs/mentions.ts"
import { filesHere, pagesIn } from "./docs/pages.ts"
import { badSamples, samplesOf } from "./docs/samples.ts"
import { NAMES, type Names } from "./names.ts"
import { RELAY, run } from "./packages.ts"

const say = (line: string) => process.stdout.write(`${line}\n`)
const began = performance.now()

/** The code that a page may talk about: not the tests, which also hold wrong names. */
const CODE = /\.(?:ts|tsx|sql|tf|json|jsonc)$|^justfile$|\.example$/
const NOT_CODE =
  /(?:^|\/)tests\/|^scripts\/(?:names\.json|src\/docs\/)|^pnpm-lock/

const files = filesHere()
const pages = pagesIn(files)
const names: Names = JSON.parse(readFileSync(NAMES, "utf8"))
const code = files
  .filter((file) => CODE.test(file) && !NOT_CODE.test(file))
  .map((file) => readFileSync(join(RELAY, file), "utf8"))
  .join("\n")

async function linesIn(app: string): Promise<Lines> {
  const bin = join(app, "node_modules/@netunolabs/relay/dist/bin.js")
  const help = async (...args: string[]) =>
    (await run(process.execPath, [bin, ...args, "--help"], { cwd: app })).stdout
  const commands = await Promise.all(
    commandsIn(await help()).map(
      async (name) => [name, flagsIn(await help(name))] as const,
    ),
  )
  const justfile = ["--justfile", join(RELAY, "justfile"), "--summary"]
  const { stdout } = await run("just", justfile, { cwd: RELAY })
  return {
    commands: new Map(commands),
    recipes: new Set(stdout.trim().split(/\s+/)),
  }
}

// Outside the repository, like whoever installs the packages.
const app = realpathSync(mkdtempSync(join(tmpdir(), "relay-docs-")))
try {
  await installInto(app)
  const problems = [
    ...brokenLinks(pages, files),
    ...unknownNames(pages, names, code),
    ...wrongCommands(pages, await linesIn(app)),
    ...(await badConfigs(pages, app)),
    ...(await badSamples(pages, app, names)),
  ]
  for (const { file, line, what } of problems.sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
  ))
    say(`${file}:${line}: ${what}`)
  const all = pages.map((page) => ({ page, ...samplesOf(page) }))
  const checked = all.flatMap(({ samples }) => samples).length
  const loose = all.flatMap(({ page, unmarked }) =>
    unmarked.map((line) => `${page.file}:${line}`),
  )
  say(
    `[docs] ${pages.length} pages, ${checked} samples checked, ${loose.length} without a mark`,
  )
  if (process.argv.includes("--unmarked")) for (const at of loose) say(at)
  process.exitCode = problems.length ? 1 : 0
} finally {
  rmSync(app, { recursive: true, force: true })
}
say(`[docs] ${((performance.now() - began) / 1000).toFixed(1)} s`)
