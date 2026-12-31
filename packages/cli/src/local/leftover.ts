import { type ChildProcess, execFileSync } from "node:child_process"
import { subscribe, unsubscribe } from "node:diagnostics_channel"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"

const CHANNEL = "child_process"
/** Written for each `workerd` that starts. */
export const RUNTIME_FILE = "workerd.json"
/** How long a killed process has to be gone. */
const GONE_MS = 5_000
/** How long the command line of a process that just started has to show up. */
const BORN_MS = 1_000

interface Left {
  pid: number
  /** When it started and what it runs: alone, a pid may already belong to another process. */
  identity: string
}

/** What the system says about this process, or empty if it does not exist or there is no `ps`. */
export function identityOf(pid: number): string {
  try {
    return execFileSync("ps", ["-o", "lstart=,command=", "-p", `${pid}`], {
      ...{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      env: { ...process.env, LC_ALL: "C" },
    }).trim()
  } catch {
    return ""
  }
}

/** The same, for a process that just started. */
function bornIdentityOf(pid: number): string {
  const limit = performance.now() + BORN_MS
  let identity = identityOf(pid)
  // On Linux, `ps` only has a name in brackets until the command line is ready.
  while (identity.endsWith("]") && performance.now() < limit)
    identity = identityOf(pid)
  return identity
}

/** Kills the process, and returns when it has let go of its files. */
function end({ pid, identity }: Left) {
  process.kill(pid, "SIGKILL")
  const limit = performance.now() + GONE_MS
  while (identityOf(pid) === identity && performance.now() < limit);
}

/**
 * Kills the `workerd` that a killed `start` left in this folder: it still has the rooms open,
 * and the next one would find them locked.
 */
export function endLeftover(folder: string): void {
  const file = join(folder, RUNTIME_FILE)
  try {
    const left: Left = JSON.parse(readFileSync(file, "utf8"))
    if (left.identity && identityOf(left.pid) === left.identity) end(left)
  } catch {}
  rmSync(file, { force: true })
}

/** Records each `workerd` that this process opens, so that the next `start` finds the leftovers. */
export function noteRuntime(folder: string): () => void {
  const file = join(folder, RUNTIME_FILE)
  const hear = (message: unknown) => {
    const { process: child } = message as { process: ChildProcess }
    child.once("spawn", () => {
      const { pid, spawnfile } = child
      if (pid === undefined || basename(spawnfile) !== "workerd") return
      const left: Left = { pid, identity: bornIdentityOf(pid) }
      writeFileSync(file, JSON.stringify(left))
    })
  }
  subscribe(CHANNEL, hear)
  return () => {
    unsubscribe(CHANNEL, hear)
    rmSync(file, { force: true })
  }
}
