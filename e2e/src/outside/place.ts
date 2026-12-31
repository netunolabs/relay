import {
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { expect } from "../steps.ts"
import { Program } from "./program.ts"

const RELAY = join(import.meta.dirname, "../../..")
const PACKED = join(RELAY, "dist")
const LEFT_OUT = new Set(["node_modules", "dist", ".relay"])
const INSTALL_MS = 240_000
const BUILD_MS = 120_000
const END_MS = 5_000

const DAY_MS = 86_400_000

// Without the credentials of whoever runs it, without install scripts, and with the 24 h
// quarantine written in a way that npm 10 also understands.
const npmrc = () => `ignore-scripts=true
before=${new Date(Date.now() - DAY_MS).toISOString()}
audit=false
fund=false
update-notifier=false
`

/** The `.tgz` files that `just pack` has just made. */
export function packed(): string[] {
  const files = globSync("*.tgz", { cwd: PACKED }).map((f) => join(PACKED, f))
  expect(
    files.length === 3,
    `${PACKED} must have 3 packages, not ${files.length}: run \`just pack\``,
  )
  return files
}

/** A folder outside the repository, with everything the proof opens. It is deleted at the end. */
export class Place {
  private readonly root = realpathSync(
    mkdtempSync(join(tmpdir(), "relay-outside-")),
  )
  private readonly temporary = join(this.root, "tmp")
  private readonly programs = new Set<Program>()
  private readonly undo: (() => Promise<unknown>)[] = []
  private cleared: Promise<void> | undefined

  constructor() {
    mkdirSync(this.temporary)
    writeFileSync(join(this.root, ".npmrc"), npmrc())
  }

  /** An empty folder, for what the proof keeps and no app sees. */
  folder(name: string): string {
    const path = join(this.root, name)
    mkdirSync(path)
    return path
  }

  /** Copies an app here, without what the working copy has installed or built. */
  copy(from: string, name = basename(from)): string {
    const app = join(this.root, name)
    const filter = (path: string) => !LEFT_OUT.has(basename(path))
    cpSync(from, app, { recursive: true, filter })
    return app
  }

  /** Starts a command that keeps running. */
  start(
    cwd: string,
    line: string[],
    more: Record<string, string> = {},
  ): Program {
    if (this.cleared) throw new Error("the proof was interrupted")
    const env = {
      ...process.env,
      ...{ NO_COLOR: "1", npm_config_userconfig: join(this.root, ".npmrc") },
      // What a killed program would leave in the temporary folder of the machine goes with ours.
      TMPDIR: this.temporary,
      ...more,
    }
    const program = new Program(line, { cwd, env })
    this.programs.add(program)
    return program
  }

  /** What deleting the folder does not clean up, such as the browser. */
  onClear(work: () => Promise<unknown>) {
    this.undo.push(work)
  }

  install(app: string, tarballs: string[]): Promise<void> {
    return this.start(app, ["npm", "install", ...tarballs]).done(INSTALL_MS)
  }

  /** Checks the types of an app and builds it. */
  build(app: string): Promise<void> {
    return this.start(app, ["npm", "run", "build"]).done(BUILD_MS)
  }

  /** A second call waits for the same cleanup: a signal and the end of the proof can come together. */
  clear(): Promise<void> {
    this.cleared ??= this.wipe()
    return this.cleared
  }

  private async wipe() {
    for (const work of this.undo) await work().catch(console.error)
    await Promise.all([...this.programs].map((program) => program.end(END_MS)))
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5 })
  }
}
