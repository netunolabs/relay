import { MAX_FIELDS, sumOf } from "@netunolabs/relay-contract"
import * as Y from "yjs"
import { cutAll, cutsIn, inBulk, joinAll } from "./bulk.ts"
import { type Change, Unfit } from "./change.ts"
import { Crowd } from "./crowd.ts"
import { watching } from "./integrate.ts"
import { type Ceiling, ceilingFor, type Limits } from "./limits.ts"
import { MAX_COPIED, Marks } from "./marks.ts"
import { isPlaced, straighten } from "./place.ts"
import { MAX_STEPS, PIECES_PER_STEP, Steps } from "./steps.ts"
import { areTold, tearsIn } from "./tears.ts"
import { plainText } from "./text.ts"
import { HEAD_BYTES, Weight } from "./weight.ts"

/** Yjs without knowing the type of each root: here all of them hold blocks. */
class Fields extends Y.Doc {
  override get<T extends typeof Y.AbstractType<unknown>>(
    name: string,
    type = Y.XmlFragment as unknown as T,
  ): InstanceType<T> {
    return super.get(name, type)
  }
}

const sizeOf = (updates: Uint8Array[]) =>
  updates.reduce((sum, { byteLength }) => sum + byteLength, 0)

/** Text around characters the page does not have, or only a request to delete them. */
export type Lack = "text" | "erasure"

/** The document in memory, and how much it takes. */
export class Page {
  /** How many steps it cost to build the page, or the last edit, even a refused one. */
  effort = 0
  private readonly work = (steps: number) => {
    this.effort += steps
  }
  doc: Y.Doc = new Fields()
  weight = new Weight(this.doc, this.work)
  /** False if something that one of the parts depends on was missing. */
  whole = true
  /** What was left out of the last edit that could go in partly. */
  lack: Lack | null = null
  private marks = new Marks(this.doc, this.work)
  private crowd = new Crowd()
  private erased = 0
  private emitted: Uint8Array[] = []

  constructor(parts: Iterable<Uint8Array>) {
    this.load(parts)
  }

  /** Rebuilds the page from its own state, as the room would read it on waking. */
  reopen(max = Infinity) {
    this.load([this.state()], max)
  }

  private load(parts: Iterable<Uint8Array>, max = Infinity) {
    // The two documents together would not fit in the room's memory.
    this.doc = new Fields()
    this.weight = new Weight(this.doc, this.work)
    this.marks = new Marks(this.doc, this.work)
    this.crowd = new Crowd()
    const { doc, crowd, work } = this
    const steps = new Steps(max, "full", work)
    doc.on("afterTransactionCleanup", (transaction) =>
      work(joinAll(transaction) / PIECES_PER_STEP),
    )
    const pass = (item: Y.Item) => {
      straighten(item, steps)
      crowd.pass(item, doc.store, steps)
      crowd.add(item)
    }
    // In a single transaction: between one part and the next, Yjs would clean repeated formatting,
    // and nobody would save the cleanup.
    watching(pass, () =>
      inBulk(doc, true, (transaction) => {
        for (const part of parts) {
          work(part.byteLength)
          const isFirst = doc.store.clients.size === 0
          const cuts = isFirst ? [] : cutsIn(doc, Y.decodeUpdate(part)).page
          for (const { item } of cuts) crowd.add(item)
          cutAll(transaction, cuts)
          Y.applyUpdate(doc, part)
          // How much it costs to open is only known for what is read at once.
          if (isFirst) crowd.settle(steps.spent)
        }
      }),
    )
    this.whole = !this.dropPending()
    this.weight = new Weight(doc, work)
    this.marks = new Marks(doc, work)
    doc.on("update", (update: Uint8Array) => this.emitted.push(update))
    doc.on("afterTransaction", (transaction) => {
      this.lose(transaction)
      this.marks.settle(transaction)
    })
  }

  // Yjs keeps what is still waiting, and would send it to everyone with the state.
  private dropPending(): Lack | null {
    const { store } = this.doc
    const { pendingStructs, pendingDs } = store
    store.pendingStructs = null
    store.pendingDs = null
    if (pendingStructs) return "text"
    return pendingDs && "erasure"
  }

  private get fields(): [string, Y.XmlFragment][] {
    return [...this.doc.share.keys()].map((n) => [
      n,
      this.doc.getXmlFragment(n),
    ])
  }

  vector(): Uint8Array {
    return Y.encodeStateVector(this.doc)
  }

  /** Everything, or only what is missing for someone who already has this vector. */
  state(known?: Uint8Array): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc, known)
  }

  /** The plain text of each field that has any. */
  text(): Record<string, string> {
    const all = this.fields.map(([name, field]) => [name, plainText(field)])
    return Object.fromEntries(all.filter(([, text]) => text))
  }

  sum(): string {
    return sumOf(this.fields)
  }

  /** Whether this field has nothing, or does not even exist. */
  isBlank(field: string): boolean {
    return !this.doc.share.has(field) || !this.doc.getXmlFragment(field).length
  }

  /**
   * Whether these fields fit next to the ones that already have something. The name of an
   * emptied one stays in Yjs forever, but does not count.
   */
  hasRoomFor(names: string[]): boolean {
    return new Set([...this.used, ...names]).size <= MAX_FIELDS
  }

  /** The fields that have something. */
  private get used(): string[] {
    return this.fields.flatMap(([name, { length }]) => (length ? [name] : []))
  }

  /** What Yjs emitted: the edit, without what stayed in `lack`, and then the cleanup it caused. */
  // If it throws, the document is left halfway, and the caller drops it.
  apply(change: Change, limits: Limits, inPart = false): Uint8Array[] {
    this.effort = 0
    const writes = change.structs.length > 0
    const before = this.excess(ceilingFor(limits, writes, true))
    const { copied } = this.marks
    const { length: used } = this.used
    const emitted = this.take(change)
    this.lack = this.dropPending()
    if (this.lack && !inPart) throw new Unfit("gap")
    if (!emitted.length) return emitted
    // In an emptied field, what comes back only names its neighbor: the field name is not in the
    // edit.
    if (this.used.length > Math.max(MAX_FIELDS, used)) throw new Unfit("shape")
    this.fit(ceilingFor(limits, writes, this.erased > 0), before)
    if (this.marks.exceeds(Math.max(MAX_COPIED, copied)))
      throw new Unfit("too_big")
    // Whoever arrives reads the whole state, in another order: what came in fast bit by bit can
    // take minutes at once, and the page would never open again.
    if (this.crowd.isRisky(this.work))
      this.reopen(writes ? MAX_STEPS : 2 * MAX_STEPS)
    return emitted
  }

  /** How much a page already over its limit has: it can only shrink. */
  private excess(max: Ceiling): Ceiling {
    const { weight } = this
    return {
      bytes: weight.exceeds(max.bytes) ? weight.measure() : 0,
      items: weight.isCrowded(max.items) ? weight.items : 0,
    }
  }

  private fit(max: Ceiling, before: Ceiling) {
    const isFull =
      this.weight.exceeds(Math.max(max.bytes, before.bytes)) ||
      this.weight.isCrowded(Math.max(max.items, before.items))
    if (isFull) throw new Unfit("full")
  }

  /** Applies the edit, checking each item and counting the work. */
  private take(change: Change): Uint8Array[] {
    const { doc, weight, marks, crowd } = this
    const steps = new Steps(MAX_STEPS, "too_big", this.work)
    const cuts = cutsIn(doc, change, steps)
    const tears = tearsIn(cuts.page)
    let heads = cuts.page.length + cuts.own.length + change.structs.length
    for (const { item } of cuts.page) {
      crowd.add(item)
      weight.add(item)
    }
    for (const item of cuts.own) weight.add(item)
    crowd.loose = cuts.own.length
    const each = (item: Y.Item) => {
      // Its block or its neighbor was already deleted: Yjs only keeps the size.
      if (!item.parent) return
      straighten(item, steps)
      if (!isPlaced(item)) throw new Unfit("shape")
      crowd.pass(item, doc.store, steps)
      crowd.add(item)
      weight.add(item)
      marks.touch(item)
      heads--
    }
    this.erased = 0
    const emitted = this.listen(() => {
      try {
        watching(each, () =>
          inBulk(doc, false, (transaction) => {
            cutAll(transaction, cuts.page)
            Y.applyUpdate(doc, change.update)
          }),
        )
      } catch (e) {
        throw e instanceof Unfit ? e : new Unfit("shape")
      }
    })
    // The state would keep the split emoji, and the screens on the page would keep the whole one.
    if (!areTold(doc, tears, emitted)) throw new Unfit("shape")
    // What arrives already deleted goes into the list of deletions, which Yjs does not pass on.
    weight.grew(sizeOf(emitted) + heads * HEAD_BYTES, this.erased)
    return emitted
  }

  /** What a transaction takes out of the state, counting what joins around it. */
  private lose(transaction: Y.Transaction) {
    const { deleteSet, beforeState } = transaction
    const encoder = new Y.UpdateEncoderV1()
    Y.iterateDeletedStructs(transaction, deleteSet, (s) => {
      if (s instanceof Y.Item) this.marks.touch(s, 1)
      if (s.id.clock >= (beforeState.get(s.id.client) ?? 0)) return
      s.write(encoder, 0)
      // A block also takes out what was already deleted inside it, and only measuring tells how
      // much.
      const isBlock = s instanceof Y.Item && s.content instanceof Y.ContentType
      this.erased += isBlock ? Infinity : HEAD_BYTES
    })
    this.erased += encoder.toUint8Array().byteLength
  }

  /** A clientID this document does not have yet. */
  newClient(): number {
    const [client = 0] = crypto.getRandomValues(new Uint32Array(1))
    const isKnown = this.doc.store.clients.has(client)
    return client && !isKnown ? client : this.newClient()
  }

  /** Puts in an empty field the block it starts with, on behalf of this clientID. */
  plant(field: string, block: string, client: number): Uint8Array[] {
    const { doc, weight } = this
    const own = doc.clientID
    const first = new Y.XmlElement(block)
    const inside = new Y.XmlText()
    doc.clientID = client
    try {
      const emitted = this.listen(() => {
        first.insert(0, [inside])
        doc.getXmlFragment(field).insert(0, [first])
      })
      for (const { _item } of [first, inside]) if (_item) weight.add(_item)
      weight.grew(sizeOf(emitted), 0)
      return emitted
    } finally {
      doc.clientID = own
    }
  }

  private listen(work: () => void): Uint8Array[] {
    this.emitted = []
    work()
    return this.emitted
  }
}
