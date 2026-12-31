import * as idb from "lib0/indexeddb"
import { uuidv4 } from "lib0/random"
import * as Y from "yjs"
import type { Vault } from "../vault.ts"
import { hasUnsent, holds, type Ledger, newLedger } from "./clocks.ts"
import { committed, openDb, rollBack, withinLimit } from "./db.ts"
import {
  absorb,
  type Disk,
  empty,
  type Facts,
  type Marks,
  NOTHING_SAVED,
  type Saved,
  type SavedFacts,
  STORES,
  type Stores,
  scan,
  storesOf,
  UNMERGED,
} from "./disk.ts"
import type { UnmergedText } from "./unmerged.ts"
import { NOTHING, type Salvage, salvage } from "./unsent.ts"

const MERGE_AT = 500
const SAVE_MS = 200

export type Opening =
  /** With the doc kept here. */
  | "whole"
  /** Empty: the doc comes from the room, and what is on disk belongs to the other tabs. */
  | "blank"
  /** No copy. */
  | "none"

/** What brings the changes from the room, and knows what the room already has. */
interface Origin {
  canWrite(): boolean
  /** There is something the room did not say it saved. */
  readonly pending: boolean
}

type Fill = (db: IDBDatabase) => Promise<unknown>
type Work = (stores: Stores) => Promise<void>

/**
 * The doc kept in this browser, for all of the person's tabs. If another tab empties it, this one
 * keeps the whole document again, not only what comes next.
 */
export class LocalCopy {
  readonly ledger: Ledger = newLedger()
  facts: Facts = { level: "read", editor: 0 }
  gen: number | null = null
  salvaged: Salvage = { overwritten: NOTHING, orphan: NOTHING }
  /** A row on disk does not open. */
  isDamaged = false
  /** The unmerged text its own database has not accepted yet: until then, it stays here too. */
  unmerged: readonly UnmergedText[] = []
  /** Of these, the ones already on disk. */
  held: ReadonlySet<string> = new Set()
  /** False: what is written from here on is only in this tab. */
  works = false
  onChange: () => void = () => {}
  private readonly vault: Vault
  private readonly name: string
  private readonly doc: Y.Doc
  /** The editor version of this tab. */
  private readonly editor: number
  private origin: Origin | null = null
  private db: IDBDatabase | null = null
  /** What is still going to disk, and whether it is doc content. */
  private readonly pending = new Map<Promise<unknown>, boolean>()
  /** The life of the copy this tab writes to. None: it has not written on this connection yet. */
  private life: string | null = null
  /** This tab does not write any more. */
  private frozen = false
  /** Another tab already read and deleted what was on disk. */
  private gone = false
  /** The other tabs that had unconfirmed changes when this one opened. */
  private unsent: Marks = new Map()
  /** How many times the person changed something in this tab. */
  private edits = 0
  private late: { db: IDBDatabase; disk: Promise<Disk> } | null = null
  private last = 0
  private added = 0
  /** The rows can shrink as soon as the room has everything. */
  private isLoose = false
  private saving: ReturnType<typeof setTimeout> | undefined

  private constructor(vault: Vault, name: string, doc: Y.Doc, editor: number) {
    this.vault = vault
    this.name = name
    this.doc = doc
    this.editor = editor
    this.ledger.mine.add(doc.clientID)
  }

  static async open(
    vault: Vault,
    name: string,
    doc: Y.Doc,
    editor: number,
    how: Opening,
  ) {
    const copy = new LocalCopy(vault, name, doc, editor)
    if (how === "none" || !vault.isOpen) return copy
    copy.works = true
    try {
      await copy.attach(how === "whole" ? (db) => copy.load(db) : null)
    } catch (e) {
      copy.freeze()
      copy.release()
      throw e
    }
    doc.on("update", copy.store)
    void copy.save()
    return copy
  }

  /** What is written reaches the disk. Without knowing which document it is, nothing is written. */
  get saves(): boolean {
    return this.works && this.gen !== null
  }

  /** Some doc content is not on disk yet. */
  get busy(): boolean {
    return [...this.pending.values()].includes(true)
  }

  /** The document has something the room did not confirm, even if it is only a deletion. */
  get dirty(): boolean {
    return this.unsent.size > 0 || hasUnsent(this.doc, this.ledger)
  }

  /** From here on, what this origin brings gets in, and the rest only if the person can write. */
  follow(origin: Origin) {
    this.origin = origin
    this.isLoose = true
  }

  /** The room said which document this is, who can write and with which editor. */
  learn(gen: number, { level, editor }: Facts) {
    const isLate = this.gen === null && this.doc.store.clients.size > 0
    // Zero means the room does not know. Saved, it would separate the copy from its document.
    this.gen = gen || this.gen
    this.facts = { level, editor: Math.max(editor, this.facts.editor) }
    void this.save()
    // What came before the number is not in any row yet.
    if (isLate) void this.settle()
  }

  /** The person is now read-only: offline, the copy opens locked. */
  lock() {
    this.facts = { ...this.facts, level: "read" }
    void this.save()
  }

  /** The room has more than before. */
  confirm() {
    this.saving ??= setTimeout(() => void this.save(), SAVE_MS)
  }

  /** Keeps this unmerged text too, and lets go of what is not in the list. */
  shelter(unmerged: readonly UnmergedText[]) {
    this.unmerged = unmerged
    void this.save(!this.shelters(unmerged))
  }

  shelters(unmerged: readonly UnmergedText[]): boolean {
    return unmerged.every(({ id }) => this.held.has(id))
  }

  async save(isText = false): Promise<void> {
    clearTimeout(this.saving)
    this.saving = undefined
    const { db, gen } = this
    if (!db || gen === null || this.frozen) return
    const facts = (stores: Stores) => this.writeFacts(stores, gen)
    const done = await this.write(db, facts, isText)
    if (!done || this.db !== db) return
    const isEmpty = this.doc.store.clients.size === 0
    if (this.isLoose && !isEmpty && this.isSettled())
      await this.compact(db, gen)
  }

  /**
   * The disk keeps what is in the document. The rest is already unmerged text, or does not open.
   */
  async settle() {
    const { db, gen, last } = this
    if (!db || gen === null) return
    await this.write(db, async ({ rows, facts }) => {
      if (!(await this.isAlive(facts, gen))) return
      rows.delete(IDBKeyRange.upperBound(last))
      rows.add(Y.encodeStateAsUpdate(this.doc))
      await committed(rows)
    })
  }

  /**
   * Waits for what is left to write. If something did not reach the disk, `works` becomes false.
   */
  async close() {
    if (this.frozen) return
    this.doc.off("update", this.store)
    await this.save()
    await this.idle()
    this.freeze()
    this.release()
  }

  /** Stops writing, and still allows reading and deleting. */
  freeze() {
    this.frozen = true
    this.doc.off("update", this.store)
    clearTimeout(this.saving)
  }

  /** The person signed out: nothing else is written or read. */
  abandon() {
    this.freeze()
    this.release()
    this.works = false
  }

  /** Everything on disk, from the other tabs too. `null`: it could not be read. */
  async read(): Promise<Saved | null> {
    await this.idle()
    const { db } = this
    const disk = db && (await withinLimit(() => scan(db)))
    if (this.gone) return NOTHING_SAVED
    return disk && withinLimit(async () => this.adopt(disk))
  }

  /**
   * Empties the copy, if nothing got in after this read. The database stays: deleting it would take
   * what another tab just wrote.
   */
  async clear(saved: Saved): Promise<boolean> {
    const { db } = this
    if (!db || this.gone) return this.gone
    return (await withinLimit(() => empty(storesOf(db), saved))) ?? this.gone
  }

  release() {
    this.db?.close()
    this.db = null
  }

  /**
   * The rows that arrive after the deadline do not enter the document. Once `keep` has them safe,
   * they leave the disk: the next opening would send them again.
   */
  async recover(keep: (saved: Saved, ledger: Ledger) => Promise<boolean>) {
    if (!this.late) return
    const { db, disk } = this.late
    const found = await disk.catch(() => null)
    if (found?.known) {
      const ledger = newLedger()
      absorb(ledger, found.known)
      absorb(ledger, this.known())
      if (await keep(found, ledger))
        await withinLimit(() => empty(storesOf(db), found))
    }
    db.close()
  }

  private attach(fill: Fill | null): Promise<void> {
    return this.track(this.connect(fill), true)
  }

  private async connect(fill: Fill | null) {
    if (!this.vault.isOpen) return this.abandon()
    const db = await openDb(this.name, STORES)
    if (!db) return this.lose()
    // Another tab deleted the copy, or the browser cleared it.
    const again = () => {
      if (!this.vault.isOpen) return this.abandon()
      if (this.frozen && this.db === db) this.gone = true
      void this.startAnother(db)
    }
    db.onversionchange = again
    db.onclose = again
    this.db = db
    this.life = null
    this.held = new Set()
    await fill?.(db)
  }

  private async startAnother(db: IDBDatabase) {
    db.close()
    if (this.db !== db) return
    this.db = null
    if (!this.frozen) await this.attach((next) => this.refill(next))
  }

  private async load(db: IDBDatabase) {
    const reading = scan(db)
    const disk = await withinLimit(() => reading)
    if (!disk) {
      // The connection stays open: the content it may still bring must not be lost.
      this.late = { db, disk: reading }
      if (this.db === db) this.lose()
      return
    }
    const { rows, last, unmerged, unsent } = this.adopt(disk)
    this.unmerged = unmerged
    this.last = last
    this.added = rows.length
    this.isDamaged = disk.isDamaged
    this.unsent = unsent
    this.doc.transact(() => {
      for (const row of rows) Y.applyUpdate(this.doc, row, this)
    }, this)
    this.salvaged = salvage(this.doc, rows, this.ledger)
    // With a gap in the middle, the room would refuse everything after it.
    this.doc.store.pendingStructs = null
    this.doc.store.pendingDs = null
  }

  private adopt({ gen, life, known, ...saved }: Disk): Saved {
    if (gen === undefined || !known) return NOTHING_SAVED
    if (this.gen !== null && this.gen !== gen) {
      // The disk belongs to another document: nothing in it is from here, and nothing from here may
      // delete it.
      this.gone = true
      return NOTHING_SAVED
    }
    if (this.gen === null) this.facts = { ...this.facts, level: known.level }
    this.gen = gen
    this.life = life ?? null
    this.merge(known)
    return saved
  }

  // Another tab writes here too: what it already knew counts.
  private merge(known: SavedFacts) {
    absorb(this.ledger, known)
    const editor = Math.max(known.editor, this.facts.editor)
    this.facts = { ...this.facts, editor }
  }

  private known(): SavedFacts {
    const { confirmed, mine } = this.ledger
    return {
      ...this.facts,
      confirmed: Y.encodeStateVector(confirmed),
      mine: [...mine],
    }
  }

  private async writeFacts({ facts }: Stores, gen: number) {
    const found = await this.lifeOf(facts, gen)
    if (this.life && this.life !== found)
      return void this.startAnother(facts.transaction.db)
    const life = found ?? uuidv4()
    const known = await this.ask<SavedFacts | undefined>(facts.get("known"))
    if (known) this.merge(known)
    facts.put(gen, "gen")
    facts.put(life, "life")
    facts.put(this.known(), "known")
    const held = this.putUnmerged(facts)
    if (this.origin) await this.mark(facts, this.origin.pending)
    await committed(facts)
    this.life = life
    this.held = held
  }

  private putUnmerged(facts: IDBObjectStore): Set<string> {
    const { unmerged, held } = this
    const next = new Set(unmerged.map(({ id }) => id))
    for (const id of held) if (!next.has(id)) facts.delete(UNMERGED + id)
    for (const piece of unmerged)
      if (!held.has(piece.id)) facts.put(piece, UNMERGED + piece.id)
    return next
  }

  // For missing content, the clocks say everything. For a deleted span, only this mark does.
  private async mark(facts: IDBObjectStore, isUnsent: boolean) {
    const { clientID } = this.doc
    if (isUnsent) return void facts.put(this.edits, clientID)
    facts.delete(clientID)
    // The other tab may still be open, and may have changed something after this one read the mark.
    for (const [tab, mark] of this.unsent)
      if ((await this.ask(facts.get(tab))) === mark) facts.delete(tab)
    this.unsent.clear()
  }

  // What the editor did while locked cannot be told apart: the new copy starts empty, and is no use
  // if something was still unsent.
  private refill(db: IDBDatabase) {
    return this.write(db, async (stores) => {
      const { gen, doc, ledger } = this
      if (gen === null) return
      if (!ledger.strays.any) stores.rows.add(Y.encodeStateAsUpdate(doc))
      else if (hasUnsent(doc, ledger)) throw new Error("mixed")
      await this.writeFacts(stores, gen)
    })
  }

  // Never throws: an error in here would stop Yjs, and the doc would stop going to the room.
  private store = (update: Uint8Array, origin: unknown) => {
    const isLocal = origin !== this.origin
    if (isLocal && !this.origin?.canWrite()) return
    if (isLocal) this.sign()
    if (isLocal) this.edits++
    const { db, gen, edits } = this
    if (!db || gen === null) return
    const row = async ({ rows, facts }: Stores) => {
      if (!(await this.isAlive(facts, gen))) return void this.startAnother(db)
      rows.add(update)
      if (isLocal) facts.put(edits, this.doc.clientID)
      await committed(rows)
    }
    void this.write(db, row, true)
    if (++this.added >= MERGE_AT) void this.compact(db, gen)
  }

  // Before the row: an old editor needs to know that it may hold what it does not understand.
  private sign() {
    if (this.facts.editor >= this.editor) return
    this.facts = { ...this.facts, editor: this.editor }
    void this.save()
  }

  /** The room has everything from here, and the editor changed nothing while locked. */
  private isSettled(): boolean {
    return !this.ledger.strays.any && !hasUnsent(this.doc, this.ledger)
  }

  // With something unsent, or rows this tab does not have, merge without building a document: Yjs
  // would drop characters that must stay.
  private async compact(db: IDBDatabase, gen: number) {
    this.added = 0
    this.isLoose = false
    await this.write(db, async ({ rows, facts }) => {
      if (!(await this.isAlive(facts, gen))) return
      const all = await this.ask<Uint8Array[]>(rows.getAll())
      if (!all.length) return
      const merged = Y.mergeUpdates(all)
      this.isLoose = !this.isSettled()
      const isWhole = !this.isLoose && holds(this.doc, merged)
      const next = isWhole ? Y.encodeStateAsUpdate(this.doc) : merged
      const gains = all.length > 1 || next.byteLength < merged.byteLength
      if (isWhole ? !gains : all.length < MERGE_AT) return
      rows.clear()
      rows.add(next)
      await committed(rows)
    })
  }

  /** False: another tab emptied the copy, and may have started another one in its place. */
  private async isAlive(facts: IDBObjectStore, gen: number): Promise<boolean> {
    const life = await this.lifeOf(facts, gen)
    return life !== undefined && (this.life ?? life) === life
  }

  private async lifeOf(facts: IDBObjectStore, gen: number) {
    const found = await this.ask<number | undefined>(facts.get("gen"))
    if (found !== undefined && found !== gen)
      throw new Error("another document")
    return this.ask<string | undefined>(facts.get("life"))
  }

  // After the copy stops, a late answer changes nothing in it.
  private async ask<T>(request: IDBRequest<T>): Promise<T> {
    const answer: T = await idb.rtop(request)
    if (request.transaction?.db !== this.db) throw new Error("late")
    return answer
  }

  // A database that stopped does not say so: without the deadline, the screen would say the doc is
  // kept.
  private write(db: IDBDatabase, work: Work, isText = false): Promise<boolean> {
    const writing = async () => {
      const done = await withinLimit(() => this.apply(db, work))
      if (!done) this.fail(db)
      return done !== null
    }
    return this.track(writing(), isText)
  }

  // All or nothing: a row without its `gen` would be read as part of whatever document comes next.
  private async apply(db: IDBDatabase, work: Work): Promise<true> {
    if (!this.vault.isOpen) throw new Error("signed out")
    const stores = storesOf(db)
    try {
      await work(stores)
    } catch (e) {
      rollBack(stores.rows.transaction)
      throw e
    }
    return true
  }

  private track<T>(work: Promise<T>, isText: boolean): Promise<T> {
    this.pending.set(work, isText)
    const end = () => {
      this.pending.delete(work)
      if (isText && !this.busy) this.onChange()
    }
    work.then(end, end)
    return work
  }

  private async idle() {
    while (this.pending.size) await Promise.allSettled(this.pending.keys())
  }

  private fail(db: IDBDatabase) {
    db.close()
    if (this.db === db) this.lose()
  }

  // After a failure, keeping only what comes next would leave a gap.
  private lose() {
    this.db = null
    if (!this.works) return
    this.works = false
    this.onChange()
  }
}
