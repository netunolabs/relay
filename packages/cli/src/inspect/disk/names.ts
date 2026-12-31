import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { isRoom } from "@netunolabs/relay-contract"
import { idOf } from "./shelves.ts"

const MAX_NAMES = 10_000

function savedIn(file: string): string[] {
  try {
    return readFileSync(file, "utf8").split("\n")
  } catch {
    return []
  }
}

/** A full or read-only disk costs the next start this name, and nothing else. */
function quietly(write: () => void) {
  try {
    write()
  } catch {}
}

/** The names of the rooms heard of so far: the disk of a cold room does not say its name. */
export class Names {
  private readonly file: string
  private readonly known = new Map<string, string>()
  /** How many names the file has, with the ones that already left. */
  private written: number

  constructor(file: string) {
    this.file = file
    const saved = savedIn(file).filter(isRoom)
    const latest = saved.slice(-MAX_NAMES)
    for (const room of latest) this.known.set(idOf("Room", room), room)
    this.written = saved.length
    if (saved.length > MAX_NAMES) this.trim()
  }

  /** The name of the room with this id, or empty. */
  of(id: string): string {
    return this.known.get(id) ?? ""
  }

  meet(room: string, id = idOf("Room", room)) {
    if (this.known.has(id)) return
    const [oldest] = this.known.keys()
    if (this.known.size >= MAX_NAMES && oldest) this.known.delete(oldest)
    this.known.set(id, room)
    if (++this.written > 2 * MAX_NAMES) return this.trim()
    // The line break comes first: a line cut in the middle does not take the next one with it.
    quietly(() => appendFileSync(this.file, `\n${room}`))
  }

  private trim() {
    const names = [...this.known.values()]
    this.written = names.length
    quietly(() => writeFileSync(this.file, names.join("\n")))
  }
}
