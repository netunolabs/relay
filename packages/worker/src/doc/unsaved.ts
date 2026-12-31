import * as Y from "yjs"
import type { Author } from "../room/log.ts"

/** How much fits here, and so in one entry. A paste bigger than this is saved at once. */
export const MAX_UNSAVED = 64_000

interface Row {
  author: Author
  at: number
  edits: Uint8Array[]
}

const keyOf = ({ sub, by = "" }: Author) => `${sub} ${by}`

/** The edits that everyone already sees and that are not in SQLite yet, joined by author. */
export class Unsaved {
  bytes = 0
  /** The tabs that sent them. */
  readonly writers = new Set<WebSocket>()
  private readonly rows = new Map<string, Row>()
  /** Which author each clientID here belongs to, and since which clock. */
  private readonly clients = new Map<number, { key: string; from: number }>()

  /** How many entries they will make. */
  get size(): number {
    return this.rows.size
  }

  /** The time of the first one, if there is any. */
  get since(): number | null {
    const [first] = this.rows.values()
    return first?.at ?? null
  }

  /** Whether this one fits, and counts on nothing that another author still has here. */
  takes(author: Author, edit: Uint8Array): boolean {
    if (this.bytes + edit.byteLength > MAX_UNSAVED) return false
    const key = keyOf(author)
    const isFree = (client: number, clock: number) => {
      const known = this.clients.get(client)
      return !known || known.key === key || clock < known.from
    }
    const { structs, ds } = Y.decodeUpdate(edit)
    const needed = structs.flatMap((s) =>
      s instanceof Y.Item ? [s.id, s.origin, s.rightOrigin, s.parent] : [s.id],
    )
    return (
      needed.every(
        (id) => !(id instanceof Y.ID) || isFree(id.client, id.clock),
      ) &&
      [...ds.clients].every(([client, ranges]) =>
        ranges.every(({ clock, len }) => isFree(client, clock + len - 1)),
      )
    )
  }

  add(author: Author, edit: Uint8Array, from: WebSocket) {
    const key = keyOf(author)
    const row = this.rows.get(key) ?? { author, at: Date.now(), edits: [] }
    row.edits.push(edit)
    this.rows.set(key, row)
    this.bytes += edit.byteLength
    this.writers.add(from)
    for (const [client, clock] of Y.parseUpdateMeta(edit).from)
      if (!this.clients.has(client))
        this.clients.set(client, { key, from: clock })
  }

  /** One entry per author, with the time of their first edit. */
  *merged(): Generator<{ author: Author; at: number; edit: Uint8Array }> {
    for (const { author, at, edits } of this.rows.values())
      yield { author, at, edit: Y.mergeUpdates(edits) }
  }

  clear() {
    this.bytes = 0
    this.writers.clear()
    this.rows.clear()
    this.clients.clear()
  }
}
