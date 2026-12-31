import type { EditRefusal } from "@netunolabs/relay-contract"
import * as idb from "lib0/indexeddb"
import { uuidv4 } from "lib0/random"
import * as Y from "yjs"
import type { ReadonlyReason } from "../status.ts"
import type { Vault } from "../vault.ts"
import { type Clocks, clockOf } from "./clocks.ts"
import { committed, openDb, withinLimit } from "./db.ts"
import type { Excerpt, Span } from "./unsent.ts"

/** Why what was written did not enter the doc. */
export type UnmergedReason =
  | EditRefusal
  | ReadonlyReason
  /** The doc is not this person's, does not exist, or this relay keeps no docs. */
  | "access"
  /** The room could not read what came from this tab. */
  | "malformed"
  /** Someone deleted the block it was in. */
  | "overwritten"
  /** The document was rebuilt. */
  | "rebuilt"
  /** The browser did not keep the copy, or lost a part of it. */
  | "broken_copy"

/** What the person wrote that cannot enter the doc by itself. */
export interface UnmergedText extends Excerpt {
  id: string
  at: number
  why: UnmergedReason
}

type List = readonly UnmergedText[]

export interface UnmergedEvents {
  onChange(): void
  /** A text just became unmerged in this tab. */
  onNew(piece: UnmergedText): void
}

const RETRY_MS = 5_000

export const unmergedOf = (
  excerpt: Excerpt,
  why: UnmergedReason,
): UnmergedText => ({
  ...excerpt,
  id: uuidv4(),
  at: Date.now(),
  why,
})

// By the span, not by the characters: "pay" inside "do not pay" is another text.
const holds = (all: Excerpt, part: Excerpt) =>
  part.spans.every(([client, from, to]) =>
    all.spans.some((s) => s[0] === client && s[1] <= from && to <= s[2]),
  )

const covered = (all: List, piece: UnmergedText) =>
  all.some((d) => holds(d, piece))

// Two tabs may set aside the same text: the one that has more stays.
const withPiece = (all: List, piece: UnmergedText): List =>
  covered(all, piece) ? all : [...all.filter((d) => !holds(piece, d)), piece]

const idsOf = (all: List) => all.map((d) => d.id).join()

/** The room has this whole span, and nobody deleted it. */
function isInDoc(doc: Y.Doc, confirmed: Clocks, [client, from, to]: Span) {
  const structs = doc.store.clients.get(client)
  const known = Math.min(
    clockOf(confirmed, client),
    Y.getState(doc.store, client),
  )
  if (!structs || known < to) return false
  for (let i = Y.findIndexSS(structs, from); i < structs.length; i++) {
    const struct = structs[i]
    if (!struct || struct.id.clock >= to) break
    if (struct.deleted) return false
  }
  return true
}

/** The message between tabs is an extra: in some browsers even creating the channel throws. */
function channelOf(name: string): BroadcastChannel | null {
  try {
    return new BroadcastChannel(name)
  } catch {
    return null
  }
}

/**
 * A person's unmerged texts in a doc, shared by their tabs. What the database does not accept stays
 * in `loose`, and this tab insists until it does.
 */
export class UnmergedTexts {
  /** What is offered to the person. */
  list: List = []
  /** The ones not in the database yet. */
  loose: List = []
  /** The last try failed. */
  failed = false
  /** What the database had last time. */
  private saved: List = []
  /** The ones that left this list, and maybe not the database yet. */
  private readonly dropped = new Set<string>()
  private readonly name: string
  private readonly vault: Vault
  private readonly room: string
  private readonly news: BroadcastChannel | null
  private readonly events: UnmergedEvents
  private db: Promise<IDBDatabase | null> | null = null
  private retrying: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor(vault: Vault, room: string, events: UnmergedEvents) {
    this.vault = vault
    this.name = vault.name("unmerged")
    this.room = room
    this.events = events
    this.news = channelOf(this.name)
    if (this.news)
      this.news.onmessage = ({ data }) => {
        if (data === room) void this.sync()
      }
    void this.sync()
  }

  /** Says whether they are all in the database: before that, the copy must not be deleted. */
  async add(unmerged: List): Promise<boolean> {
    if (!unmerged.length) return true
    if (!this.vault.isOpen) return false
    for (const piece of unmerged)
      if (!covered(this.list, piece)) this.events.onNew(piece)
    this.loose = unmerged.reduce(withPiece, this.loose)
    this.show()
    await this.sync()
    return !unmerged.some((piece) => covered(this.loose, piece))
  }

  async drop(ids: readonly string[]) {
    if (!ids.length) return
    for (const id of ids) this.dropped.add(id)
    this.loose = this.without(this.loose)
    this.show()
    await this.sync()
  }

  /** An unmerged text goes away by itself once the document has it. */
  settle(doc: Y.Doc, confirmed: Clocks) {
    const isSaved = (d: UnmergedText) =>
      d.spans.every((span) => isInDoc(doc, confirmed, span))
    void this.drop(this.list.filter(isSaved).map((d) => d.id))
  }

  /**
   * The ones the copy keeps come back on the next opening. For the others, this tab still insists.
   */
  close(held: ReadonlySet<string>) {
    this.closed = true
    this.loose = this.loose.filter((d) => !held.has(d.id))
    void this.sync()
  }

  /** The person signed out: nothing from here stays, not even in memory. */
  abandon() {
    this.closed = true
    this.list = this.loose = this.saved = []
    this.disconnect()
    this.events.onChange()
  }

  /** Reads the database and writes to it what changed here. */
  private async sync(): Promise<void> {
    clearTimeout(this.retrying)
    if (!this.vault.isOpen) return this.abandon()
    this.db ??= this.connect()
    const db = await this.db
    const done = db && (await withinLimit(() => this.write(db)))
    if (!done) this.fail(db)
    if (this.closed && !this.loose.length) this.disconnect()
  }

  private async connect() {
    const db = await openDb(this.name, [["unmerged"]])
    if (!db) return null
    const lost = () => this.startAnother(db)
    db.onversionchange = lost
    db.onclose = lost
    return db
  }

  // The browser closed the database, or cleared it: what the screen shows goes back into it.
  private startAnother(db: IDBDatabase) {
    db.close()
    if (!this.vault.isOpen) return this.abandon()
    this.db = null
    this.loose = this.list
    this.saved = []
    void this.sync()
  }

  // The connection may have died silently: the next try opens another.
  private fail(db: IDBDatabase | null) {
    db?.close()
    this.db = null
    this.failed = true
    this.show()
    clearTimeout(this.retrying)
    this.retrying = setTimeout(() => void this.sync(), RETRY_MS)
  }

  private disconnect() {
    clearTimeout(this.retrying)
    this.news?.close()
    void this.db?.then((db) => db?.close())
    this.db = null
  }

  // An answer that misses the deadline still counts: what it wrote is written.
  private async write(db: IDBDatabase): Promise<true> {
    if (!this.vault.isOpen) throw new Error("signed out")
    const store = db
      .transaction("unmerged", "readwrite")
      .objectStore("unmerged")
    const found: List = (await idb.rtop(store.get(this.room))) ?? []
    const { loose } = this
    const dropped = [...this.dropped]
    const next = this.over(found)
    const isNews = idsOf(found) !== idsOf(next)
    if (isNews && next.length) store.put(next, this.room)
    else if (isNews) store.delete(this.room)
    await committed(store)
    if (!this.vault.isOpen) throw new Error("signed out")
    this.saved = next
    this.loose = this.loose.filter((d) => !loose.includes(d))
    for (const id of dropped) this.dropped.delete(id)
    this.failed = false
    this.show()
    if (isNews) this.tell()
    return true
  }

  private over(saved: List): List {
    return this.loose.reduce(withPiece, this.without(saved))
  }

  private without(all: List): List {
    return all.filter((d) => !this.dropped.has(d.id))
  }

  private show() {
    const known = new Map(this.list.map((d) => [d.id, d]))
    this.list = this.over(this.saved).map((d) => known.get(d.id) ?? d)
    this.events.onChange()
  }

  private tell() {
    try {
      this.news?.postMessage(this.room)
    } catch {}
  }
}
