import * as Y from "yjs"
import { PIECES_PER_STEP, type Work } from "./steps.ts"

/** How much the page's sum can copy: the open marks, once per span of text. */
export const MAX_COPIED = 100_000_000
// Copying a mark costs the same as reading a hundred of its characters.
const PER_COPY = 100

// How many spans the cleanup goes through without holding up the room. Copying a mark costs more.
const MAX_PASSED = 50_000_000
const PASSED_PER_STEP = 100
const PER_MARK = 20

// Measured only once: a mark can have a megabyte, and each typed character goes through it.
const widths = new WeakMap<Y.ContentFormat, number>()

function widthOf(mark: Y.ContentFormat): number {
  const { key, value } = mark
  if (value === null) return 0
  const width =
    widths.get(mark) ?? PER_COPY + key.length + JSON.stringify(value).length
  widths.set(mark, width)
  return width
}

function read(text: Y.XmlText) {
  const open = new Map<string, number>()
  let [length, width, copied] = [0, 0, 0]
  let isSame = false
  for (let o = text._start; o; o = o.right) {
    length++
    if (o.deleted) continue
    const { content } = o
    if (content instanceof Y.ContentFormat) {
      const own = widthOf(content)
      width += own - (open.get(content.key) ?? 0)
      open.set(content.key, own)
    } else if (!isSame) copied += width
    isSame = !(content instanceof Y.ContentFormat)
  }
  return { length, copied, marks: open.size }
}

/**
 * What the page's formatting costs to read and to clean. The count of what is copied runs above
 * the real one, and is only checked at the limit.
 */
export class Marks {
  copied = 0
  /** The texts the transaction changed, and how many pieces left each one. */
  private readonly touched = new Map<Y.XmlText, number>()
  private readonly marked = new Set<Y.XmlText>()
  private readonly doc: Y.Doc
  private readonly work: Work

  constructor(doc: Y.Doc, work: Work) {
    this.doc = doc
    this.work = work
    this.count()
  }

  /** A piece went into its text, or left it. */
  touch({ parent, content }: Y.Item, erased = 0) {
    if (!(parent instanceof Y.XmlText)) return
    this.touched.set(parent, (this.touched.get(parent) ?? 0) + erased)
    if (content instanceof Y.ContentFormat) this.marked.add(parent)
  }

  // Repeated formatting does not show: when removing it would freeze the room, it stays.
  settle(transaction: Y.Transaction) {
    let passed = 0
    for (const [text, erased] of this.touched) {
      if (!text._hasFormatting || text._item?.deleted) continue
      const { length, copied, marks } = read(text)
      this.work(length / PIECES_PER_STEP)
      this.copied += copied
      passed +=
        length * (erased + (this.marked.has(text) ? PER_MARK * marks : 0))
    }
    this.touched.clear()
    this.marked.clear()
    if (passed >= MAX_PASSED) transaction._needFormattingCleanup = false
    if (transaction._needFormattingCleanup) this.work(passed / PASSED_PER_STEP)
  }

  exceeds(max: number): boolean {
    if (this.copied > max) this.count()
    return this.copied > max
  }

  private count() {
    this.copied = 0
    for (const structs of this.doc.store.clients.values()) {
      this.work(structs.length / PIECES_PER_STEP)
      for (const s of structs) {
        if (!(s instanceof Y.Item && s.content instanceof Y.ContentType))
          continue
        const { type } = s.content
        if (type instanceof Y.XmlText && type._hasFormatting)
          this.copied += read(type).copied
      }
    }
  }
}
