import { createHash, createHmac } from "node:crypto"
import type { Stats } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { WORKER_NAME } from "../../local/settings.ts"

/** The object classes of the Worker. */
export type Kind = "Room" | "Archive" | "Person"

const ID_BYTES = 16

/**
 * The id that `workerd` gives to the object with this name: an HMAC of the name, and another of
 * the first one, with the hash of the class name as the key.
 */
export function idOf(kind: Kind, name: string): string {
  const key = createHash("sha256").update(`${WORKER_NAME}-${kind}`).digest()
  const half = (of: string | Buffer) =>
    createHmac("sha256", key).update(of).digest().subarray(0, ID_BYTES)
  const first = half(name)
  return Buffer.concat([first, half(first)]).toString("hex")
}

/** The file of an object, and what the system says about it. */
export interface Book {
  id: string
  file: string
  /** The last write, in ms. */
  at: number
  /** The last write to the WAL. Its file only exists while the object is in memory. */
  walAt: number | null
  /** Changes when the content changes. */
  mark: string
}

const EXTENSION = ".sqlite"
const statOf = (file: string): Promise<Stats | null> =>
  stat(file).catch(() => null)

/** Where Miniflare keeps each object. */
export class Shelves {
  private readonly root: string

  constructor(state: string) {
    this.root = join(state, "do")
  }

  /** The file of the object with this name, whether it exists or not. */
  fileOf(kind: Kind, name: string): string {
    return join(this.dirOf(kind), `${idOf(kind, name)}${EXTENSION}`)
  }

  async list(kind: Kind): Promise<Book[]> {
    const dir = this.dirOf(kind)
    const names = await readdir(dir).catch(() => [])
    const ids = names
      .filter((name) => /^[\da-f]{64}\.sqlite$/.test(name))
      .map((name) => name.slice(0, -EXTENSION.length))
    const books = await Promise.all(ids.map((id) => this.book(dir, id)))
    return books.filter((book) => book !== null)
  }

  private dirOf(kind: Kind): string {
    return join(this.root, `${WORKER_NAME}-${kind}`)
  }

  private async book(dir: string, id: string): Promise<Book | null> {
    const file = join(dir, `${id}${EXTENSION}`)
    const [db, wal] = await Promise.all([statOf(file), statOf(`${file}-wal`)])
    if (!db) return null
    const marks = [db.mtimeMs, db.size, wal?.mtimeMs ?? "", wal?.size ?? ""]
    return {
      ...{ id, file, at: Math.max(db.mtimeMs, wal?.mtimeMs ?? 0) },
      ...{ walAt: wal?.mtimeMs ?? null, mark: marks.join(" ") },
    }
  }
}
