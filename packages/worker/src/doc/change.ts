import type { EditRefusal } from "@netunolabs/relay-contract"
import * as Y from "yjs"

/** How many pieces, or deleted ranges, a message can bring: the same as a whole page. */
export const MAX_PIECES = 150_000
/** How deep a block sits inside another, or a value inside another. */
export const MAX_LEVELS = 100

/**
 * An edit that does not go in, found when it is read, when it is checked or only after it is
 * applied.
 */
export class Unfit extends Error {
  readonly why: EditRefusal

  constructor(why: EditRefusal) {
    super(why)
    this.why = why
  }
}

export type Struct = Y.Item | Y.GC | Y.Skip

/** The ranges an update deletes, by clientID. */
export type Erasure = Y.Transaction["deleteSet"]

/** A Yjs update already read, and still outside the page. */
export interface Change {
  update: Uint8Array
  structs: Struct[]
  ds: Erasure
}

// The Yjs numbers for what a page keeps: deleted, characters, mark, block and value, and the size
// of what nobody kept, or has not arrived yet.
const KINDS = new Set([0, 1, 4, 6, 7, 8, 10])
const ELEMENT = 3
const TEXT = 6
const OBJECT = 118
const LIST = 117

// Too deep, and building the page's sum would overflow the stack.
const isDeep = (value: unknown, level = 1): boolean =>
  typeof value === "object" &&
  value !== null &&
  (level > MAX_LEVELS ||
    Object.values(value).some((inside) => isDeep(inside, level + 1)))

// Two bytes on the network become a hundred in memory: an edit with too many pieces stops while it
// is read. A list inside a value is also a piece.
class Reader extends Y.UpdateDecoderV1 {
  private readonly clients = new Set<number>()
  private pieces = 0
  private ranges = 0
  private level = 0

  override readClient(): number {
    const client = super.readClient()
    // Yjs would forget what came before it in the same message.
    if (this.clients.has(client)) throw new Unfit("shape")
    this.clients.add(client)
    this.countPiece()
    return client
  }

  override readInfo(): number {
    this.countPiece()
    const info = super.readInfo()
    if (!KINDS.has(info & 31)) throw new Unfit("shape")
    return info
  }

  override readTypeRef(): number {
    const type = super.readTypeRef()
    if (type !== ELEMENT && type !== TEXT) throw new Unfit("shape")
    return type
  }

  override readAny(): unknown {
    const { arr, pos } = this.restDecoder
    const kind = arr[pos]
    if (kind !== OBJECT && kind !== LIST) return super.readAny()
    this.countPiece()
    if (++this.level > MAX_LEVELS) throw new Unfit("shape")
    this.restDecoder.pos++
    const inside: unknown[] = []
    for (let left = this.readLen(); left > 0; left--) {
      if (kind === OBJECT) this.readString()
      inside.push(this.readAny())
    }
    this.level--
    return inside
  }

  override readJSON(): unknown {
    const json = this.readString()
    for (const c of json) if (c === "{" || c === "[") this.countPiece()
    const value: unknown = JSON.parse(json)
    if (isDeep(value)) throw new Unfit("shape")
    return value
  }

  override readDsClock(): number {
    if (++this.ranges > MAX_PIECES) throw new Unfit("too_big")
    return super.readDsClock()
  }

  private countPiece() {
    if (++this.pieces > MAX_PIECES) throw new Unfit("too_big")
  }
}

// Yjs applies the start of a cut update before it complains about the end. Read whole here, it
// throws without touching the page.
export const changeOf = (update: Uint8Array): Change => ({
  update,
  ...Y.decodeUpdateV2(update, Reader),
})

// Whoever reconnects also sends what we already have: it adds nothing, but Yjs would split the text
// of others next to it, even in the middle of an emoji.
export function newsOf(doc: Y.Doc, change: Change): Change {
  const isKnown = ({ id }: Struct) =>
    id.clock < Y.getState(doc.store, id.client)
  if (!change.structs.some(isKnown)) return change
  return changeOf(Y.diffUpdate(change.update, Y.encodeStateVector(doc)))
}

/** The clientIDs this edit writes with. */
export const writersOf = ({ structs }: Change): number[] => [
  ...new Set(structs.map((s) => s.id.client)),
]
