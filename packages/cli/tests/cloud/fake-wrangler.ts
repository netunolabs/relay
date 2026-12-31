import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import type { Failure } from "../../src/cloud/wrangler.ts"

/** What the fake wrangler does when it is called. */
export interface Act {
  targets?: string[]
  failure?: Failure
  /** Someone answers no to its question. */
  isDeclined?: boolean
  /** Keeps running until a signal arrives. */
  hangs?: boolean
  /** While it runs, it only ends with its caller. It says when it hears a Ctrl+C. */
  isDeaf?: boolean
  /** What it says of the Worker before the deploy: that it exists, or why it cannot tell. */
  found?: true | Failure | "hangs"
}

/** What it saw in one call. */
export interface Call {
  args: string[]
  cwd: string
  env: Record<string, string>
  config: Record<string, unknown>
  /** The path and the mode of each file it got. */
  files: { path: string; mode: number }[]
  secrets: Record<string, string> | null
}

const code = (act: Act, log: string, asks: string) => `
const { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } = require("node:fs")
const act = ${JSON.stringify(act)}
const args = process.argv.slice(2)
const isAsk = args.includes("deployments")
const after = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : null
const files = [after("--config"), after("--secrets-file")].filter(Boolean)
const read = (path) => path && JSON.parse(readFileSync(path, "utf8"))
const { WRANGLER_OUTPUT_FILE_PATH: report, CLOUDFLARE_ENV, CLOUDFLARE_API_TOKEN } = process.env
const seen = isAsk ? ${JSON.stringify(asks)} : ${JSON.stringify(log)}
// Whole at once: the test looks at it while this runs.
writeFileSync(seen + ".new", JSON.stringify({
  args, cwd: process.cwd(), env: { CLOUDFLARE_ENV, CLOUDFLARE_API_TOKEN },
  config: read(files[0]), secrets: read(after("--secrets-file")),
  files: files.map((path) => ({ path, mode: statSync(path).mode & 0o777 })),
}))
renameSync(seen + ".new", seen)
const tell = (entry) => appendFileSync(report, JSON.stringify(entry) + "\\n")
tell({ type: "wrangler-session", version: 1 })
const fail = (failure) => {
  if (isAsk) console.error("what wrangler says")
  tell({ type: "command-failed", version: 1, ...failure })
  process.exitCode = 1
}
const hang = () => {
  if (act.isDeaf) process.on("SIGINT", () => console.log("heard"))
  const caller = process.ppid
  setInterval(() => { if (process.ppid !== caller) process.exit() }, 100)
}
if (isAsk) {
  if (act.found === "hangs") hang()
  else if (act.found !== true) fail(act.found ?? { code: 10007, message: "failed." })
} else if (act.failure) fail(act.failure)
else if (act.hangs) {
  hang()
  console.log("uploading")
} else if (act.isDeclined) tell({ type: "deploy", version: 1, version_id: null })
else tell({ type: "deploy", version: 1, version_id: "v", targets: act.targets ?? [] })
`

/** A wrangler that only writes down what it is asked, installed in this folder. */
export function installWrangler(
  root: string,
  act: Act = {},
  version = "4.999.0",
) {
  const dir = join(root, "node_modules/wrangler")
  mkdirSync(join(dir, "bin"), { recursive: true })
  const manifest = {
    name: "wrangler",
    version,
    bin: { wrangler: "./bin/w.cjs" },
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest))
  writeFileSync(join(dir, "bin/w.cjs"), code(act, logOf(root), asksOf(root)))
}

/** An `npx` that does the same. Returns the folder to put in PATH. */
export function installNpx(root: string, act: Act = {}): string {
  const dir = join(root, "bin")
  mkdirSync(dir)
  const file = join(dir, "npx")
  writeFileSync(
    file,
    `#!/usr/bin/env node\n${code(act, logOf(root), asksOf(root))}`,
  )
  chmodSync(file, 0o755)
  return dir
}

const logOf = (root: string) => join(root, "wrangler-call.json")
const asksOf = (root: string) => join(root, "wrangler-ask.json")

const read = (file: string): Call | null =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null

/** The last deploy it was asked for, or null if there was none. */
export const callIn = (root: string) => read(logOf(root))

/** The last time it was asked whether the Worker exists, or null if it never was. */
export const askIn = (root: string) => read(asksOf(root))
