import { spawn } from "node:child_process"
import { realpathSync } from "node:fs"
import { join } from "node:path"
import { isObject } from "@netunolabs/relay-contract"
import { FOLDER, hasKeys, savedKeys } from "../local/keys.ts"
import { Stop } from "../local/stop.ts"
import { Problem } from "../problem.ts"
import { API, PAGE } from "./protocol.ts"

const WAIT_MS = 3_000

const say = (line: string) => process.stdout.write(`${line}\n`)

const EPHEMERAL =
  "The screen of one with --ephemeral only opens at the URL it prints"

/** The folder of the `start` that answers at this URL, or nothing. */
async function folderAt(url: string): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(WAIT_MS)
    const said: unknown = await (
      await fetch(`${url}${API}/status`, { signal })
    ).json()
    return isObject(said) && typeof said.folder === "string"
      ? said.folder
      : null
  } catch {
    return null
  }
}

/** The URL of the `start` that runs in the folder `root`. `ephemeral` says how to find one with no folder. */
export async function runningIn(
  root: string,
  ephemeral: string,
): Promise<string> {
  const notRunning = (why: string) =>
    new Problem(
      `${why}. Run \`npx @netunolabs/relay start\` here in another terminal, and then this command again. ${ephemeral}`,
    )
  const mine = join(root, FOLDER)
  if (!hasKeys(mine))
    throw notRunning("no `relay start` is running in this folder")
  const { url } = savedKeys(root)
  const folder = await folderAt(url)
  if (!folder)
    throw notRunning(
      `the \`relay start\` of this folder is not running: nothing answers at ${url}`,
    )
  if (realpathSync(folder) === realpathSync(mine)) return url
  throw notRunning(
    `the \`relay start\` of this folder is not running: ${url} is the one of ${folder}`,
  )
}

/** With no browser to open, the URL is already in the terminal. */
function browse(url: string) {
  const [command, ...args] = {
    darwin: ["open", url],
    win32: ["cmd", "/c", "start", "", url],
  }[process.platform as "darwin" | "win32"] ?? ["xdg-open", url]
  const child = spawn(command ?? "", args, { stdio: "ignore", detached: true })
  child.on("error", () => {})
  child.unref()
}

export interface InspectAsk {
  isQuiet: boolean
}

/** The screen of this folder's `start`, which serves it. */
export async function inspectLocal({ isQuiet }: InspectAsk): Promise<number> {
  const url = `${await runningIn(process.cwd(), EPHEMERAL)}${PAGE}`
  say(`The screen is at ${url}`)
  if (!isQuiet) browse(url)
  return 0
}

/** The live relay, read-only. This process serves the screen until someone stops it. */
export async function inspectCloud({
  isQuiet,
  port,
  content,
}: InspectAsk & { port: number; content: boolean }): Promise<number> {
  const { openCloud } = await import("./cloud/index.ts")
  const { serveSource } = await import("./http/serve.ts")
  const stop = new Stop()
  const { env } = process
  const source = await openCloud({ root: process.cwd(), env, content, say })
  try {
    const served = await serveSource(source, port)
    say(`The screen of the live relay is at ${served.url}. Ctrl+C to stop`)
    if (!isQuiet) browse(served.url)
    await stop.asked
    await served.close()
    return 0
  } finally {
    await source.close?.()
    stop.forget()
  }
}
