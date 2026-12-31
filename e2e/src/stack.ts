import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Mode } from "@netunolabs/relay/config"
import { newKey } from "@netunolabs/relay-contract/keys"
import type { TicketKey } from "@netunolabs/relay-server"
import type { Target } from "../../packages/cli/src/cloud/smoke/guest.ts"
import { until } from "./watch.ts"

const WORKER = join(import.meta.dirname, "../../packages/worker")

export interface Stack extends Target {
  mode: Mode
  /** Checks what the relay sends to the API. */
  callbackSecret: string
  /** Swaps the relay as a deploy does: every room restarts, and comes back from disk. */
  restart(change?: Change): Promise<string>
  /** Kills everything at once, without notice. Only what was on disk comes back, on `restart`. */
  crash(): Promise<void>
  /** Returns only once the process is dead: another one can use its ports. */
  stop(): Promise<void>
}

export interface Change {
  /** Public keys next to the key of this stack. They do not stay: each change brings its own. */
  others?: TicketKey[]
  /** They stay for the next changes. */
  vars?: Record<string, string>
}

interface StackOptions {
  mode?: Mode
  origins?: string[]
  log?: string
  /** The API handler. Without it, `api` keeps only the test rooms, and nobody answers for agents. */
  handlerUrl?: string
  /** What else the Worker reads, such as `DEBUG` and `LIMITS`. */
  vars?: Record<string, string>
}

/** What a relay says about itself in `/healthz`. */
export interface Health {
  version: string
  mode: Mode | null
  /** The variable that is missing or invalid. */
  flaw: string | null
}

// wrangler puts what it finds in the environment over the `--env-file`: a `PUBLIC_URL` from the
// shell would make the Worker refuse every ticket.
const FROM_SHELL = ["PATH", "HOME", "USER", "TMPDIR", "XDG_CONFIG_HOME", "CI"]

/** The environment of `wrangler dev`, with nothing it does not need. */
export function quietEnv(shell: NodeJS.ProcessEnv): Record<string, string> {
  const kept = FROM_SHELL.flatMap((name) => {
    const value = shell[name]
    return value === undefined ? [] : [[name, value]]
  })
  return {
    ...Object.fromEntries(kept),
    WRANGLER_HIDE_BANNER: "true",
    WRANGLER_SEND_METRICS: "false",
  }
}

/** The ports a stack uses, from its own on: the relay, the API and the inspector. */
export const portsOf = (port: number) => [port, port + 1, port + 1_000]

/** Who the relay calls in this mode. */
function calling(mode: Mode, handlerUrl: string): Record<string, string> {
  if (!handlerUrl || mode === "none") return {}
  return mode === "api"
    ? { CALLBACK_URL: handlerUrl }
    : { AGENT_URL: handlerUrl }
}

/** `wrangler dev` silently ignores what it does not know: only the Worker knows what applied. */
export function assertUp(live: Health, mode: Mode, handlerUrl: string) {
  if (live.mode !== mode)
    throw new Error(`the relay started in ${live.mode} mode, not ${mode}`)
  const want = mode === "api" && !handlerUrl ? "CALLBACK_URL" : null
  if (live.flaw !== want)
    throw new Error(`the relay started, and reports ${live.flaw ?? "no flaw"}`)
}

/** This process and its descendants: wrangler is a wrapper, and a grandchild has the rooms. */
function treeOf(root: number): number[] {
  const all = execFileSync("ps", ["-A", "-o", "pid=,ppid="], {
    encoding: "utf8",
  })
  const known = all.split("\n").map((line) => line.trim().split(/\s+/))
  const tree = [root]
  // The list grows while we walk it: each one brings its children.
  for (const one of tree)
    for (const [pid, parent] of known)
      if (Number(parent) === one) tree.push(Number(pid))
  return tree
}

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** The whole relay in `wrangler dev`, with keys that are valid only while it runs. */
export async function startStack(
  port: number,
  {
    mode = "api",
    origins = [],
    log = "warn",
    handlerUrl = "",
    vars = {},
  }: StackOptions = {},
): Promise<Stack> {
  const url = `http://127.0.0.1:${port}`
  const dir = mkdtempSync(join(tmpdir(), "relay-"))
  const { publicJwk, privateJwk } = await newKey("local")
  const secret = randomBytes(32).toString("base64url")
  const callbackSecret = randomBytes(32).toString("base64url")
  const set = { ...vars }
  let wrangler: ChildProcess | null = null

  const launch = async (others: TicketKey[]) => {
    const version = `local-${randomBytes(4).toString("hex")}`
    const declared = {
      PUBLIC_URL: url,
      UPSTREAM: mode,
      TICKET_PUBLIC_KEYS: JSON.stringify({ keys: [publicJwk, ...others] }),
    }
    const file = join(dir, "env")
    const lines = Object.entries(declared).map(([k, v]) => `${k}='${v}'\n`)
    writeFileSync(file, lines.join(""), { mode: 0o600 })
    // `--env-file` only brings what `wrangler.jsonc` declares, and silently drops the rest.
    const more = {
      ...{ VERSION: version, ALLOWED_ORIGINS: origins.join(",") },
      ...{ INTERNAL_SECRET: secret, CALLBACK_SECRET: callbackSecret },
      ...calling(mode, handlerUrl),
      ...set,
    }
    const args = [
      ["--ip", "127.0.0.1"],
      ["--port", String(port)],
      ["--inspector-port", String(port + 1_000)],
      ["--persist-to", join(dir, "state")],
      ["--env-file", file],
      ["--show-interactive-dev-session=false"],
      ["--log-level", log],
      ...Object.entries(more).map(([k, v]) => ["--var", `${k}:${v}`]),
    ].flat()
    const child = spawn(
      join(WORKER, "node_modules/.bin/wrangler"),
      ["dev", "--local", ...args],
      {
        cwd: WORKER,
        stdio: ["ignore", "inherit", "inherit"],
        env: quietEnv(process.env),
      },
    )
    wrangler = child
    const up = async () => {
      if (child.exitCode !== null) throw new Error("wrangler dev crashed")
      const live = await fetch(`${url}/healthz`)
        .then((r) => r.json() as Promise<Health>)
        .catch(() => null)
      // By version: the relay of another folder, with other keys, may answer on the same port.
      return live?.version === version ? live : null
    }
    const live = await until(up, "wrangler dev", { ms: 60_000, every: 100 })
    assertUp(live, mode, handlerUrl)
    return version
  }

  const kill = async () => {
    const child = wrangler
    if (child?.exitCode !== null || !child.kill("SIGTERM")) return
    await once(child, "exit")
  }
  const stop = async () => {
    const dead = kill()
    rmSync(dir, { recursive: true, force: true })
    await dead
  }
  process.once("exit", stop)

  try {
    const stack: Stack = {
      ...{ mode, url, key: privateJwk, secret, callbackSecret },
      version: await launch([]),
      async restart({ others = [], vars = {} } = {}) {
        Object.assign(set, vars)
        await kill()
        stack.version = await launch(others)
        return stack.version
      },
      async crash() {
        const tree = wrangler?.pid ? treeOf(wrangler.pid) : []
        for (const pid of tree) if (isAlive(pid)) process.kill(pid, "SIGKILL")
        await until(() => !tree.some(isAlive), "the death of the relay")
      },
      stop,
    }
    return stack
  } catch (e) {
    await stop()
    throw e
  }
}
