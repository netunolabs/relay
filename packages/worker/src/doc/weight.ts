import * as Y from "yjs"
import { BYTES_PER_STEP, PIECES_PER_STEP, type Work } from "./steps.ts"
import { nestedIn } from "./values.ts"

/** The most a piece costs in the state besides what is inside it: the id and the neighbors. */
export const HEAD_BYTES = 40

// A deleted piece takes a third of a live one, and a list inside a value takes the same as a live
// one.
const extraOf = (item: Y.Item) => (item.deleted ? 0 : 2 + 3 * nestedIn(item))

/**
 * How much a page takes. The counts run above the real ones, and are only checked when that
 * would change the answer.
 */
export class Weight {
  /** The state has at most this, and at least this minus the slack. */
  private bytes: number
  private slack = 0
  private extra = 0
  private isCounted = false
  private readonly doc: Y.Doc
  private readonly work: Work

  constructor(doc: Y.Doc, work: Work = () => {}) {
    this.doc = doc
    this.work = work
    this.bytes = Y.encodeStateAsUpdate(doc).byteLength
    this.count()
  }

  add(item: Y.Item) {
    this.extra += extraOf(item)
    this.isCounted = false
  }

  /** What came into the state, at most, and what left it. */
  grew(arrived: number, erased: number) {
    this.bytes += arrived
    this.slack += arrived + erased
    this.isCounted = false
  }

  /** How many live pieces the page weighs. */
  get items(): number {
    let thirds = this.extra
    for (const structs of this.doc.store.clients.values())
      thirds += structs.length
    return thirds / 3
  }

  isCrowded(max: number): boolean {
    if (this.items <= max) return false
    if (!this.isCounted) this.count()
    return this.items > max
  }

  exceeds(max: number): boolean {
    if (this.bytes <= max) return false
    if (this.bytes - this.slack <= max) this.measure()
    return this.bytes > max
  }

  /** The real size. It costs building the whole state. */
  measure(): number {
    if (!this.slack) return this.bytes
    this.bytes = Y.encodeStateAsUpdate(this.doc).byteLength
    this.slack = 0
    this.work(this.bytes / BYTES_PER_STEP)
    return this.bytes
  }

  private count() {
    this.extra = 0
    this.isCounted = true
    for (const structs of this.doc.store.clients.values()) {
      this.work(structs.length / PIECES_PER_STEP)
      for (const s of structs) if (s instanceof Y.Item) this.extra += extraOf(s)
    }
  }
}
