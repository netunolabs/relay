import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { isObject } from "@netunolabs/relay-contract"
import type { Stop } from "../local/stop.ts"
import { Problem } from "../problem.ts"

/** The oldest one that this deploy is tested with. */
export const MIN_WRANGLER = "4.176.2"
const RANGE = `^${MIN_WRANGLER}`
const INSTALL = `\`npm i -D wrangler@${RANGE}\``

/** How to call wrangler. */
export interface Tool {
  command: string
  args: string[]
  /** The installed version, or the range that `npx` downloads. */
  version: string
}

const numbersOf = (version: string) => version.split(/[.-]/, 3).map(Number)

/** The same major version, and not older. */
export function serves(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = numbersOf(version)
  const [least = 0, minorLeast = 0, patchLeast = 0] = numbersOf(MIN_WRANGLER)
  if (major !== least) return false
  return minor === minorLeast ? patch >= patchLeast : minor > minorLeast
}

/** The one installed in this folder, or in one above it, as Node would find it. */
function installedIn(place: string): Tool | null {
  const dir = join(place, "node_modules/wrangler")
  const file = join(dir, "package.json")
  if (!existsSync(file)) {
    const above = dirname(place)
    return above === place ? null : installedIn(above)
  }
  const { version, bin } = JSON.parse(readFileSync(file, "utf8"))
  const args = [join(dir, bin.wrangler)]
  return { command: process.execPath, args, version }
}

const isCi = ({ CI = "" }: NodeJS.ProcessEnv) =>
  !["", "0", "false"].includes(CI)

/**
 * The first one with a version we can use, or the one that `npx` downloads. Not in a CI: it would run
 * next to the secrets, with no lockfile.
 */
export function findWrangler(places: string[], env: NodeJS.ProcessEnv): Tool {
  const found = places.flatMap((place) => installedIn(place) ?? [])
  const usable = found.find(({ version }) => serves(version))
  if (usable) return usable
  if (isCi(env)) {
    const [old] = found
    const what = old
      ? `the wrangler of this project is ${old.version}, and this deploy needs ${RANGE}`
      : "there is no wrangler in this project, and a CI does not download one next to your secrets"
    throw new Problem(`${what}: run ${INSTALL}, and commit the lockfile`)
  }
  const args = ["--yes", `wrangler@${RANGE}`]
  return { command: "npx", args, version: RANGE }
}

/** Why wrangler stopped, as it writes it for another program. */
export interface Failure {
  code: number | null
  message: string
}

export interface Outcome {
  isDone: boolean
  /** The URLs that the Worker got. */
  targets: string[]
  failure: Failure | null
  /** Someone answered no to one of its questions, and nothing was deployed. */
  isCanceled: boolean
  /** What it wrote, if it ran quietly. */
  said: string
}

type Report = Omit<Outcome, "isDone" | "said">

/** The file where wrangler writes what it did: one JSON per line. */
function readReport(file: string): Report {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : []
  const report: Report = { targets: [], failure: null, isCanceled: false }
  for (const line of lines) {
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {}
    if (!isObject(entry)) continue
    if (entry.type === "deploy") {
      const { targets, version_id } = entry
      if (Array.isArray(targets)) report.targets = targets.map(String)
      // It exits with 0 in this case too.
      else report.isCanceled = version_id === null
    }
    if (entry.type === "command-failed") {
      const code = Number.isInteger(entry.code) ? Number(entry.code) : null
      report.failure = { code, message: `${entry.message ?? ""}` }
    }
  }
  return report
}

interface Run {
  args: string[]
  /** Where wrangler reads the `.env` with the Cloudflare token. */
  cwd: string
  env: NodeJS.ProcessEnv
  /** Where it writes what it did. */
  report: string
  stop: Stop
  /** Asks nothing, and writes nothing to the terminal. */
  isQuiet?: boolean
}

/** Runs wrangler in the same terminal, and waits for it to exit. */
export async function runWrangler(
  tool: Tool,
  { args, cwd, env, report, stop, isQuiet = false }: Run,
): Promise<Outcome> {
  const child = spawn(tool.command, [...tool.args, ...args], {
    ...{ cwd, stdio: isQuiet ? ["ignore", "pipe", "pipe"] : "inherit" },
    env: {
      ...env,
      WRANGLER_OUTPUT_FILE_PATH: report,
      ...{ WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
      // With an environment chosen, the Worker would be deployed under another name.
      CLOUDFLARE_ENV: "",
    },
  })
  let said = ""
  for (const out of [child.stdout, child.stderr])
    out?.on("data", (piece: Buffer) => {
      said += piece.toString()
    })
  void stop.asked.then((signal) => child.kill(signal))
  try {
    const [code] = await once(child, "close")
    return { isDone: code === 0, said, ...readReport(report) }
  } catch (cause) {
    throw new Problem(
      `could not run ${tool.command}, which downloads wrangler: ${(cause as Error).message}. Install it in the project with ${INSTALL}`,
    )
  }
}
