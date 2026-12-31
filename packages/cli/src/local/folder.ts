import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Problem } from "../problem.ts"
import { FOLDER, hasKeys } from "./keys.ts"
import { endLeftover } from "./leftover.ts"

const MARK = "# From `relay start`: the rooms and the keys of this computer."
/** `SQLITE_BUSY`: another process holds the file. */
const BUSY = 5

export interface Folder {
  path: string
  /** Where Miniflare keeps the rooms. */
  state: string
  /** Deletes the rooms, and only them. */
  reset(): void
  /** Releases the folder for another `start`. */
  close(): void
}

// On Node 22 and 24, loading `node:sqlite` is enough to print a warning in the terminal.
function sqlite() {
  const { emitWarning } = process
  process.emitWarning = () => {}
  try {
    return process.getBuiltinModule("node:sqlite")
  } finally {
    process.emitWarning = emitWarning
  }
}

/** Whether it has a key file of the relay: one restored from a backup comes without the `.gitignore`. */
const hasOurKeys = (path: string): boolean =>
  ["cloud.json", "keys.json"].some((name) => {
    try {
      const keys = JSON.parse(readFileSync(join(path, name), "utf8"))
      return [keys.secret, keys.callbackSecret].every(
        (one) => typeof one === "string",
      )
    } catch {
      return false
    }
  })

/** Whether the folder is ours: empty, with our keys, or with the mark that `start` leaves in it. */
function isOurs(path: string): boolean {
  if (!statSync(path).isDirectory()) return false
  const ignore = join(path, ".gitignore")
  return existsSync(ignore)
    ? readFileSync(ignore, "utf8").startsWith(MARK)
    : readdirSync(path).length === 0 || hasOurKeys(path)
}

/**
 * Holds the folder while this process lives. The system also releases the SQLite lock of a
 * process that died without closing anything.
 */
function hold(path: string): () => void {
  const { DatabaseSync } = sqlite()
  const db = new DatabaseSync(join(path, "lock"))
  try {
    db.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE")
  } catch (e) {
    db.close()
    if ((e as { errcode?: number }).errcode !== BUSY) throw e
    throw new Problem(
      `a \`relay start\` is already running in this folder, and two would damage the rooms. Stop the other one, or use --ephemeral for a separate one (${path})`,
    )
  }
  return () => db.close()
}

/** Makes the relay's folder in `root`, or checks that the one already there is ours. */
export function folderIn(root: string): string {
  const path = join(root, FOLDER)
  if (existsSync(path) && !isOurs(path))
    throw new Problem(
      `${path} already exists, and the relay did not create it: nothing in it was changed. Move it away, or run this in another folder`,
    )
  const ignore = join(path, ".gitignore")
  if (existsSync(ignore)) return path
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 })
    writeFileSync(ignore, `${MARK}\n*\n`)
  } catch (e) {
    const { code = "" } = e as NodeJS.ErrnoException
    if (!["EACCES", "EPERM", "EROFS"].includes(code)) throw e
    throw new Problem(
      `cannot write to ${root} (${code}), where the rooms and the keys are kept. Run this in another folder. \`relay start\` also accepts --ephemeral`,
    )
  }
  return path
}

/** Opens the relay's folder in `root`, only for this process. */
export function openFolder(root: string): Folder {
  const path = folderIn(root)
  const close = hold(path)
  const state = join(path, "state")
  const reset = () => rmSync(state, { recursive: true, force: true })
  return { path, state, reset, close }
}

const TEMPORARY = "relay-ephemeral-"

/** In a shared `/tmp`, the folder of another person could point to any process. */
function isMine(path: string) {
  const me = process.getuid?.()
  return me === undefined || lstatSync(path).uid === me
}

/** Deletes the folders of a `start` that was killed, and ends the `workerd` it left behind. */
function sweep(parent: string) {
  for (const name of readdirSync(parent)) {
    const root = join(parent, name)
    const path = join(root, FOLDER)
    // One with no keys yet may be from a `start` that is still starting.
    if (!name.startsWith(TEMPORARY) || !hasKeys(path)) continue
    try {
      if (!isMine(root)) continue
      hold(path)()
      endLeftover(path)
      rmSync(root, { recursive: true, force: true })
    } catch {}
  }
}

/** A folder that goes away when the relay closes, with the keys and the rooms. */
export function openTemporary(): Folder {
  sweep(tmpdir())
  const root = mkdtempSync(join(tmpdir(), TEMPORARY))
  const folder = openFolder(root)
  const close = () => {
    process.off("exit", close)
    folder.close()
    // `workerd` may still be closing its files.
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
  // The second signal exits without closing anything.
  process.once("exit", close)
  return { ...folder, close }
}
