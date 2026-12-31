import { type ChildProcess, fork } from "node:child_process"
import { extname, join } from "node:path"
import type { Cell } from "../protocol.ts"

/** A file, and what to read from it. */
export interface Job {
  file: string
  statements: string[]
  /** How many rows of each, at most. */
  most: number
}

export type Result =
  | { columns: string[]; rows: Cell[][]; isCut: boolean; error?: undefined }
  | { error: string }

export type Answer =
  | { results: Result[]; error?: undefined }
  | { error: string }

/** It went over the time limit, and the read was cut. */
export class TooSlow extends Error {}

const IDLE_MS = 30_000
// In the build, both files are side by side, with the same extension.
const CHILD = join(
  import.meta.dirname,
  `reader-child${extname(import.meta.filename)}`,
)

/**
 * Reads SQLite in a separate process: the one in Node blocks its caller, and only killing a
 * process cuts a query that never ends.
 */
export class Reader {
  private child: ChildProcess | null = null
  private turn: Promise<unknown> = Promise.resolve()
  private idle: ReturnType<typeof setTimeout> | undefined
  private isClosed = false

  /** One request at a time, in the order they arrived. */
  read(jobs: Job[], ms: number): Promise<Answer[]> {
    const mine = this.turn.then(() => this.ask(jobs, ms))
    this.turn = mine.catch(() => {})
    return mine
  }

  close() {
    this.isClosed = true
    this.end()
  }

  private async ask(jobs: Job[], ms: number): Promise<Answer[]> {
    if (this.isClosed) throw new Error("closed")
    if (!jobs.length) return []
    clearTimeout(this.idle)
    const child = this.child ?? this.start()
    const { promise, resolve, reject } = Promise.withResolvers<Answer[]>()
    const late = setTimeout(() => {
      this.end()
      reject(new TooSlow())
    }, ms)
    const died = () => reject(new Error("the disk reader crashed"))
    child.once("message", resolve)
    child.once("exit", died)
    // One that never starts has no "exit".
    child.once("error", died)
    try {
      child.send(jobs)
      return await promise
    } finally {
      clearTimeout(late)
      child.off("message", resolve)
      child.off("exit", died)
      child.off("error", died)
      this.idle = setTimeout(() => this.end(), IDLE_MS).unref()
    }
  }

  private start(): ChildProcess {
    // Without the environment: the developer's keys have no use there.
    const child = fork(CHILD, [], {
      ...{ execArgv: ["--no-warnings"], serialization: "advanced", env: {} },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    })
    const forget = () => {
      if (this.child === child) this.child = null
    }
    child.once("exit", forget)
    child.on("error", forget)
    this.child = child
    return child
  }

  private end() {
    clearTimeout(this.idle)
    this.child?.kill("SIGKILL")
    this.child = null
  }
}
