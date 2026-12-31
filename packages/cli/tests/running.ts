import { type ChildProcess, spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:net"
import { join } from "node:path"
import { until } from "./tab.ts"

export const BIN = join(import.meta.dirname, "../src/bin.ts")

export async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1")
  await once(probe, "listening")
  const address = probe.address()
  await once(probe.close(), "close")
  if (!address || typeof address === "string")
    throw new Error("the server has no port")
  return address.port
}

const running = new Set<ChildProcess>()
// A test that fails midway never reaches its `stop`.
process.once("exit", () => {
  for (const relay of running) relay.kill()
})

/** The `relay` command in a real process. */
export class Running {
  /** Everything it wrote, to stdout and stderr. */
  out = ""
  readonly exit: Promise<number | null>
  readonly process: ChildProcess

  constructor(cwd: string, args: string[], bin = BIN) {
    this.process = spawn(process.execPath, [bin, ...args], {
      ...{ cwd, stdio: ["ignore", "pipe", "pipe"] },
      env: { ...process.env, NO_COLOR: "1" },
    })
    for (const from of [this.process.stdout, this.process.stderr])
      from?.on("data", (piece: Buffer) => {
        this.out += piece.toString()
      })
    running.add(this.process)
    this.exit = once(this.process, "close").then(([code]) => {
      running.delete(this.process)
      return code
    })
  }

  /** Waits until it says this, or throws with what it said instead. */
  async says(what: string | RegExp, ms = 30_000): Promise<void> {
    const isSaid = () =>
      typeof what === "string" ? this.out.includes(what) : what.test(this.out)
    const wait = () => {
      if (isSaid()) return true
      const { exitCode, signalCode } = this.process
      if (exitCode !== null || signalCode)
        throw new Error(`it exited: ${this.out}`)
      return false
    }
    await until(wait, `${what}, and it said: ${this.out}`, ms)
  }

  async stop(signal: NodeJS.Signals = "SIGTERM"): Promise<number | null> {
    this.process.kill(signal)
    return this.exit
  }
}

/** A `relay start` that is live on a free port. */
export async function startFrom(
  bin: string,
  cwd: string,
  ...args: string[]
): Promise<Running & { url: string }> {
  const port = await freePort()
  const running = new Running(cwd, ["start", "--port", `${port}`, ...args], bin)
  await running.says("The relay is live")
  return Object.assign(running, { url: `http://127.0.0.1:${port}` })
}

export const startIn = (cwd: string, ...args: string[]) =>
  startFrom(BIN, cwd, ...args)
