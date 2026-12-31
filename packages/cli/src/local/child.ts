import { type ChildProcess, spawn } from "node:child_process"
import { once } from "node:events"
import { constants } from "node:os"
import { Problem } from "../problem.ts"

/** The exit code of a process that a signal killed, as the shell counts it. */
const codeOf = (signal: NodeJS.Signals): number =>
  128 + (constants.signals[signal] ?? 0)

/** The developer's app, running next to the relay. */
export class Child {
  /** The code it exited with. */
  readonly exit: Promise<number>
  private readonly process: ChildProcess

  constructor(command: string, env: Record<string, string>) {
    // The signal goes to the whole group. `trap` makes the shell wait for the app to close, and run nothing else.
    this.process = spawn(`trap exit INT TERM HUP\n${command}`, {
      ...{ shell: true, stdio: "inherit", detached: true },
      env: { ...process.env, ...env },
    })
    this.exit = this.ended(command)
    // The second signal exits without waiting: without this, the app would stay behind and hold its port.
    process.once("exit", () => this.signal("SIGKILL"))
  }

  private async ended(command: string): Promise<number> {
    try {
      const [code, signal] = (await once(this.process, "exit")) as [
        number | null,
        NodeJS.Signals | null,
      ]
      // What the command left in the background goes down with the relay too.
      this.signal("SIGTERM")
      return signal ? codeOf(signal) : (code ?? 0)
    } catch (cause) {
      throw new Problem(`could not run "${command}": ${cause}`)
    }
  }

  signal(name: NodeJS.Signals): void {
    const { pid } = this.process
    if (pid === undefined) return
    try {
      process.kill(-pid, name)
    } catch {}
  }
}
