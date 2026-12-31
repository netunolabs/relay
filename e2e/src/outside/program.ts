import { type ChildProcess, spawn } from "node:child_process"
import { once } from "node:events"
import { setTimeout as sleep } from "node:timers/promises"
import { until } from "../watch.ts"

const TAIL_LINES = 40
const CLOSE_MS = 15_000
/** The last thing it wrote may still be on its way. */
const REST_MS = 100

/** What `relay start` says when it is ready. */
export const UP = /The relay is live/
const PAGE = /http:\/\/localhost:\d+/

export interface Setting {
  cwd: string
  env: NodeJS.ProcessEnv
}

/** A command in its own process group: `npx` and `npm` open other processes. */
export class Program {
  readonly line: string
  /** Everything it wrote, on stdout and stderr. */
  out = ""
  /** The code it exited with, or the signal that killed it. */
  readonly exit: Promise<number | NodeJS.Signals>
  isOver = false
  private readonly process: ChildProcess

  constructor([command = "", ...args]: string[], setting: Setting) {
    this.line = [command, ...args].join(" ")
    this.process = spawn(command, args, {
      ...{ ...setting, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    })
    for (const from of [this.process.stdout, this.process.stderr])
      from?.on("data", (piece: Buffer) => {
        this.out += piece.toString()
      })
    // A grandchild that kept the output open would hold whoever waits for `close`.
    this.exit = once(this.process, "exit").then(async ([code, signal]) => {
      await sleep(REST_MS)
      this.isOver = true
      return code ?? signal
    })
    // Whoever does not wait for it finds out in `says` or in `done`.
    this.exit.catch(() => {})
  }

  /** Waits for it to write something, and returns what matched. */
  says(what: RegExp, ms = 60_000): Promise<RegExpExecArray> {
    const heard = () => {
      const found = what.exec(this.out)
      if (!found && this.isOver) throw this.failure("exited too early")
      return found
    }
    return until(heard, `${what} from \`${this.line}\``, { ms, every: 50 })
  }

  /** Waits for it to end well. */
  async done(ms: number): Promise<void> {
    const code = await this.within(ms)
    if (code !== 0) throw this.failure(`exited with ${code}`)
  }

  /** The signal reaches the whole group, as in a terminal. Says if anyone was still in it. */
  signal(name: NodeJS.Signals | 0): boolean {
    const { pid } = this.process
    try {
      return pid !== undefined && process.kill(-pid, name)
    } catch {
      return false
    }
  }

  /** Closes the whole group, also what an `npx` that exited left behind. By force after the deadline. */
  async end(ms: number): Promise<void> {
    this.signal("SIGTERM")
    const late = performance.now() + ms
    while (this.signal(0) && performance.now() < late) await sleep(50)
    this.signal("SIGKILL")
    await this.exit.catch(() => {})
  }

  /** A Ctrl+C. Returns the code it exited with. */
  async close(): Promise<number | NodeJS.Signals> {
    this.signal("SIGINT")
    return this.within(CLOSE_MS)
  }

  private async within(ms: number): Promise<number | NodeJS.Signals> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">((done) => {
      timer = setTimeout(done, ms, "late")
    })
    const code = await Promise.race([this.exit, late])
    clearTimeout(timer)
    if (code !== "late") return code
    this.signal("SIGKILL")
    throw this.failure(`did not end in ${ms / 1_000} s`)
  }

  private failure(why: string): Error {
    const tail = this.out.trim().split("\n").slice(-TAIL_LINES).join("\n")
    return new Error(`\`${this.line}\` ${why}:\n${tail}`)
  }
}

/** The URL that Vite prints. */
export async function pageOf(program: Program): Promise<string> {
  const [url] = await program.says(PAGE)
  return url
}
