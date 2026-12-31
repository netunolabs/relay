import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/**
 * A folder with secrets, that only your account on this computer can open and that goes away with
 * the process.
 */
export interface Scratch {
  path: string
  /** Saves a JSON file in it, and returns its path. */
  write(name: string, value: unknown): string
  remove(): void
}

export function openScratch(): Scratch {
  const path = mkdtempSync(join(tmpdir(), "relay-deploy-"))
  const remove = () => {
    process.off("exit", remove)
    rmSync(path, { recursive: true, force: true })
  }
  // The second Ctrl+C exits without running any `finally`.
  process.once("exit", remove)
  return {
    path,
    remove,
    write(name, value) {
      const file = join(path, name)
      writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
      return file
    },
  }
}
