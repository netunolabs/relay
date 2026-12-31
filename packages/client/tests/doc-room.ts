import {
  type Blocked,
  Close,
  type CloseCode,
  DOC,
  type DocFrame,
  type EditRefusal,
  fieldOf,
  fromBase64Url,
  type Here,
  type Level,
  MAX_CATCH_UP_BYTES,
  MAX_EDIT_BYTES,
  MAX_FIELDS,
  type Opening,
  type OpenRefusal,
  openingOf,
  packDoc,
  type RefusedFrame,
  readDoc,
  type ShutFrame,
  sumOf,
} from "@netunolabs/relay-contract"
import * as Y from "yjs"

export const LATENCY = 5
/** How often the room saves, and how long it waits for characters it lost. */
const SYNC_MS = 2_000
const LOST_MS = 60_000
const SYSTEM = "system:realtime"
/** The field the tabs here write in, when the test names no other. */
export const FIELD = "body"

export const linesOf = (doc: Y.Doc, field = FIELD): string[] =>
  doc
    .getXmlFragment(field)
    .toArray()
    .map((block) =>
      (block as Y.XmlElement)
        .toArray()
        .map((kid) => (kid instanceof Y.XmlText ? kid.toString() : "|"))
        .join(""),
    )

export const textOf = (doc: Y.Doc, field = FIELD): string =>
  linesOf(doc, field).join("\n")

const rootsOf = (doc: Y.Doc): [string, Y.XmlFragment][] =>
  [...doc.share.keys()].map((name) => [name, doc.getXmlFragment(name)])

const openingIn = (bytes: Uint8Array): Opening | null => {
  const message = readDoc(bytes)
  return message && openingOf(message)
}

/** A connection, from both sides. What is on the wire when it drops is lost. */
export class Wire {
  static readonly OPEN = 1
  static rooms = new Map<string, FakeRoom>()
  static all: Wire[] = []
  readyState = 0
  binaryType = ""
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number; reason: string }) => void) | null = null
  readonly person: string
  readonly level: Level
  readonly tab: string
  readonly query: URLSearchParams
  /** The tab closed: what it had already sent still arrives. */
  private closing = false
  readonly url: string
  /** What the tab sent, in order. */
  readonly sent: (string | Uint8Array)[] = []
  readonly got: string[] = []
  /** Frames from the room that get lost on the way, by type. */
  readonly loses = new Set<string>()
  /** How long each frame takes from here to the room, or from there to here. */
  delay = LATENCY
  private readonly room: FakeRoom

  constructor(url: string, protocols: string[]) {
    const { pathname, searchParams } = new URL(url)
    const name = decodeURIComponent(pathname.split("/").at(-1) ?? "")
    const room = Wire.rooms.get(name)
    if (!room) throw new Error(`no room ${name}`)
    const [person = "", level, tab = ""] = (protocols[1] ?? "").split("|")
    this.url = url
    this.query = searchParams
    this.person = person
    this.tab = tab
    this.level = level === "write" ? "write" : "read"
    this.room = room
    Wire.all.push(this)
    this.later(() => {
      this.readyState = Wire.OPEN
      this.onopen?.()
      room.enter(this)
    })
  }

  send(data: string | Uint8Array) {
    const frame = typeof data === "string" ? data : data.slice()
    if (frame !== "ping") this.sent.push(frame)
    this.later(() => {
      if (frame === "ping") this.say("pong")
      else this.room.hear(this, frame)
    })
  }

  /** A frame from the room. */
  say(frame: object | string | Uint8Array) {
    const isJson = !(frame instanceof Uint8Array) && typeof frame === "object"
    const data = isJson ? JSON.stringify(frame) : frame
    const kind =
      data instanceof Uint8Array
        ? readDoc(data)?.t
        : /"t":"(\w+)"/.exec(data)?.[1]
    if (kind && this.loses.has(kind)) return
    this.later(() => {
      if (this.closing) return
      if (kind) this.got.push(kind)
      const raw = data instanceof Uint8Array ? data.slice().buffer : data
      this.onmessage?.({ data: raw })
    })
  }

  close() {
    this.closing = true
    setTimeout(() => {
      this.readyState = 3
      this.room.leave(this)
    }, LATENCY)
  }

  /** The room closes, and what it said before still arrives. */
  dismiss(code: number, reason: string) {
    this.room.leave(this)
    this.later(() => this.cut(code, reason))
  }

  /** The room crashes, or the network drops. */
  cut(code = 1006, reason = "") {
    if (this.readyState === 3) return
    this.readyState = 3
    this.room.leave(this)
    if (!this.closing) this.onclose?.({ code, reason })
  }

  /** What the tab sent, already read. */
  messages(type: string) {
    return this.sent
      .filter((frame) => frame instanceof Uint8Array)
      .map(readDoc)
      .filter((message) => message?.t === type)
  }

  /** What the tab sent in JSON, in order. */
  frames(type?: string): Record<string, unknown>[] {
    return this.sent
      .filter((frame) => typeof frame === "string")
      .map((frame) => JSON.parse(frame) as Record<string, unknown>)
      .filter(({ t }) => type === undefined || t === type)
  }

  /** Each time the tab asked for the doc, in the URL or in a message. */
  get openings(): Opening[] {
    const first = this.query.get("doc")
    const sent = this.sent.filter((frame) => frame instanceof Uint8Array)
    const all = first === null ? sent : [fromBase64Url(first), ...sent]
    return all.flatMap((bytes) => openingIn(bytes) ?? [])
  }

  private later(work: () => void) {
    setTimeout(() => {
      if (this.readyState !== 3) work()
    }, this.delay)
  }
}

/** What the API answers to each person. */
export type Access = Level | "not_found" | "unauthenticated" | "conflict"

/** What an `all` left out: text around lost characters, or a request to delete them. */
type Lack = "text" | "erasure"

interface Line {
  id: string
  /** The doc is open on this connection. */
  open: boolean
  editor: number
  asked: boolean
  refused: boolean
  /** It saw something that is only in the room's memory. */
  owed: boolean
  lacks: { what: Lack; since: number } | null
  /** The number of its last edit that got in. */
  last: number
  state: unknown
  kit: unknown
}

/** The tab that sent an edit, and what changes for it when the edit gets in. */
interface Sender {
  wire: Wire
  line: Line
  accept(): void
}

const FRESH = { asked: false, refused: false, lacks: null }

/** What was left waiting for characters this document does not have, which it forgets. */
function dropPending({ store }: Y.Doc): Lack | null {
  const { pendingStructs, pendingDs } = store
  store.pendingStructs = store.pendingDs = null
  if (pendingStructs) return "text"
  return pendingDs && "erasure"
}

/**
 * A room's doc, with real Yjs, that follows the contract and obeys the test: it passes each edit on
 * at once, and saves it later, one row per person.
 */
export class FakeRoom {
  readonly name: string
  doc = new Y.Doc()
  /** The room's clientID in this document: only the blocks it plants belong to it. */
  gen = 0
  /** The `gen` it tells. A test can make it not know. */
  toldGen: number | null = null
  /** The lowest editor version that can write here. */
  editor = 0
  blocked: Blocked | null = null
  maxFields = MAX_FIELDS
  /** The sum of the last snapshot, while no row comes after it. */
  sum: string | null = null
  /** Refuses the next edits that this function matches. */
  refuse: ((update: Uint8Array) => EditRefusal | null) | null = null
  /** Closes the connection that sends an edit this function matches. */
  choke: ((update: Uint8Array) => CloseCode | null) | null = null
  /** The doc opens for nobody. */
  shutting: OpenRefusal | null = null
  readonly access = new Map<string, Access>()
  /** Whose each clientID is. */
  readonly owners = new Map<number, string>()
  readonly lines = new Map<Wire, Line>()
  /** How many connections have entered. */
  entries = 0
  /** How often it saves. */
  syncMs = SYNC_MS
  /** Each saved row. */
  readonly log: { person: string; update: Uint8Array }[] = []
  /** A row entered `log`. */
  onChange: () => void = () => {}
  /** What everyone already sees and a crash still loses, by person. */
  private readonly unsaved = new Map<string, Uint8Array[]>()
  private alarm: ReturnType<typeof setTimeout> | undefined
  /** The last snapshot, and how many rows it already counts. */
  private base = { state: Y.encodeStateAsUpdate(this.doc), upto: 0 }

  constructor(name: string) {
    this.name = name
    Wire.rooms.set(name, this)
    this.rebuild()
  }

  get text(): string {
    return textOf(this.doc)
  }

  textIn(field: string): string {
    return textOf(this.doc, field)
  }

  /** What is left if the room crashes now. */
  get onDisk(): Y.Doc {
    const doc = new Y.Doc()
    const { state, upto } = this.base
    const rows = this.log.slice(upto).map(({ update }) => update)
    doc.transact(() => {
      for (const update of [state, ...rows]) Y.applyUpdate(doc, update)
    })
    return doc
  }

  /** Rebuilds the doc, with another `gen`. */
  rebuild() {
    const doc = new Y.Doc()
    this.gen = doc.clientID
    this.forget(doc)
    this.sum = null
    this.owners.clear()
    this.owners.set(this.gen, SYSTEM)
    this.base = { state: Y.encodeStateAsUpdate(doc), upto: this.log.length }
    this.cutAll()
  }

  /** Crashes, with everyone in it, and loses what it did not save. */
  crash() {
    this.forget(this.onDisk)
    this.cutAll()
  }

  /**
   * Sleeps with the connections open and loses the same. Whoever saw any of it says again what they
   * have.
   */
  doze() {
    this.forget(this.onDisk)
    for (const wire of this.open) {
      const line = this.lineOf(wire)
      line.last = 0
      if (!line.owed) continue
      Object.assign(line, { owed: false, asked: false, lacks: null })
      this.ask(wire)
    }
  }

  private forget(doc: Y.Doc) {
    clearTimeout(this.alarm)
    this.unsaved.clear()
    this.doc = doc
    // Only the blocks the room plants belong to it.
    doc.clientID = this.gen
  }

  private cutAll() {
    for (const wire of [...this.lines.keys()]) wire.cut(1012, "restarted")
  }

  /** Opens the doc again from its own state, and tells everyone how it ended up. */
  snapshot() {
    this.flush()
    const state = Y.encodeStateAsUpdate(this.doc)
    this.base = { state, upto: this.log.length }
    this.doc = this.onDisk
    this.doc.clientID = this.gen
    this.tellSum(sumOf(rootsOf(this.doc)))
  }

  /** A test can tell a wrong sum. */
  tellSum(sum: string) {
    this.sum = sum
    for (const wire of this.open) this.compare(wire)
  }

  // A tab that still has something to give back does not compare: its page may have what the room
  // is missing.
  private compare(wire: Wire) {
    const { sum } = this
    const isBusy = this.lineOf(wire).asked && this.canWrite(wire)
    if (sum !== null && !isBusy) wire.say({ t: "sum", sum })
  }

  /** The API changes someone's access, and the room kicks them. */
  grant(person: string, access: Access) {
    this.access.set(person, access)
    this.flush()
    for (const wire of [...this.lines.keys()])
      if (wire.person === person) wire.dismiss(Close.kicked, "kicked")
  }

  /** An edit that comes through the API, in a field that already started. */
  edit(work: (doc: Y.Doc) => void, person = "user:bot", field = FIELD) {
    this.plant(field, "paragraph")
    this.flush()
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.doc))
    const before = Y.encodeStateVector(doc)
    doc.transact(() => work(doc))
    this.write(person, Y.encodeStateAsUpdate(doc, before))
  }

  setEditor(editor: number) {
    this.flush()
    const locked = this.open.filter((wire) => !this.canWrite(wire))
    this.editor = editor
    this.tellDocs()
    for (const wire of locked) {
      this.lineOf(wire).asked = false
      if (this.canWrite(wire)) this.ask(wire)
    }
  }

  setBlocked(blocked: Blocked | null) {
    this.blocked = blocked
    this.tellDocs()
  }

  /** The doc closes for everyone, and does not open until the test says so. */
  shut(code: OpenRefusal) {
    this.shutting = code
    for (const wire of this.open) this.turnOut(wire, code)
  }

  enter(wire: Wire) {
    // A ticket from before the person was kicked does not open the room.
    if ((this.access.get(wire.person) ?? "write") !== wire.level)
      return wire.cut(Close.bad_ticket, "revoked")
    this.entries++
    const line: Line = {
      ...{ id: `c${this.entries}`, open: false, editor: 0, last: 0 },
      ...{ ...FRESH, owed: false, state: null, kit: null },
    }
    this.lines.set(wire, line)
    const people = [...this.lines].map(([w, l]) => this.here(w, l))
    wire.say({ t: "init", me: line.id, level: wire.level, people })
    this.tell({ t: "people", set: [this.here(wire, line)], gone: [] }, wire)
    const doc = wire.query.get("doc")
    if (doc !== null) this.opened(wire, line, openingIn(fromBase64Url(doc)))
  }

  leave(wire: Wire) {
    const line = this.lines.get(wire)
    if (!line) return
    if (line.open) this.flush()
    this.lines.delete(wire)
    this.tell({ t: "people", set: [], gone: [line.id] })
  }

  hear(wire: Wire, frame: string | Uint8Array) {
    const line = this.lines.get(wire)
    // The room already closed it.
    if (!line) return
    if (typeof frame === "string")
      return this.read(wire, line, JSON.parse(frame) as Record<string, unknown>)
    const message = readDoc(frame)
    if (message?.t === "open")
      return this.opened(wire, line, openingOf(message))
    if (!line.open || !message) return
    if (message.t !== "edit" && message.t !== "all") return
    if (wire.level !== "write") return this.expel(wire, "forbidden")
    if (line.refused || !this.canWrite(wire)) return
    this.take(wire, line, message.t === "all", message.n, message.data)
  }

  private read(wire: Wire, line: Line, frame: Record<string, unknown>) {
    if (frame.t === "here") {
      if ("state" in frame) line.state = frame.state
      if ("kit" in frame) line.kit = frame.kit
      const people = { t: "people", set: [this.here(wire, line)], gone: [] }
      return this.tell(people)
    }
    if (frame.t === "save") return line.open ? this.flush() : undefined
    if (frame.t === "close" && frame.block === DOC) {
      this.flush()
      line.open = false
      return
    }
    const field = frame.t === "field" ? fieldOf(frame) : null
    if (!field) return this.expel(wire, "bad_message")
    if (wire.level !== "write") return this.expel(wire, "forbidden")
    if (!line.open || !this.canWrite(wire)) return
    this.plant(field.field, field.seed, wire)
  }

  private expel(wire: Wire, code: CloseCode) {
    this.flush()
    wire.dismiss(Close[code], "expelled")
  }

  // A new request on the same connection starts everything over: what it owed from the other one
  // does not count.
  private opened(wire: Wire, line: Line, opening: Opening | null) {
    if (!opening) return this.expel(wire, "bad_message")
    if (this.shutting) return this.turnOut(wire, this.shutting)
    this.flush()
    const { n, editor, vector } = opening
    Object.assign(line, { ...FRESH, open: true, editor, last: 0 })
    this.tellDoc(wire)
    const known = vector.byteLength ? vector : undefined
    wire.say(packDoc("all", n, Y.encodeStateAsUpdate(this.doc, known)))
    if (this.canWrite(wire)) this.ask(wire)
    else this.compare(wire)
  }

  private turnOut(wire: Wire, code: OpenRefusal) {
    this.lineOf(wire).open = false
    const frame: ShutFrame = { t: "shut", block: DOC, code }
    wire.say(frame)
  }

  /** Puts in an empty field the block it starts with, on behalf of the room. */
  plant(field: string, seed: string, wire?: Wire) {
    const used = rootsOf(this.doc).filter(([, { length }]) => length)
    if (used.some(([name]) => name === field)) return
    if (used.length >= this.maxFields) {
      const frame: RefusedFrame = {
        ...{ t: "refused", block: DOC, field, code: "limited" },
      }
      return wire?.say(frame)
    }
    this.flush()
    const [update] = this.listen(() =>
      this.doc.transact(() => {
        const first = new Y.XmlElement(seed)
        first.insert(0, [new Y.XmlText()])
        this.doc.getXmlFragment(field).insert(0, [first])
      }),
    )
    if (!update) return
    this.keep([{ person: SYSTEM, update }])
    this.tellOpen(packDoc("edit", 0, update))
    this.tellSaved()
  }

  private take(
    wire: Wire,
    line: Line,
    all: boolean,
    n: number,
    update: Uint8Array,
  ) {
    const fatal = this.choke?.(update)
    if (fatal) return this.expel(wire, fatal)
    const lack = this.lackOf(update)
    if (lack && !all) {
      if (line.lacks?.what !== "text") this.ask(wire)
      return
    }
    const max = all ? MAX_CATCH_UP_BYTES : MAX_EDIT_BYTES
    const writers = [...Y.parseUpdateMeta(update).to.keys()]
    const isTaken = writers.some(
      (client) => (this.owners.get(client) ?? wire.person) !== wire.person,
    )
    const code =
      (update.byteLength > max && "too_big") ||
      (isTaken && "conflict") ||
      this.refuse?.(update)
    if (code) return this.turnAway(wire, line, n, code)
    const accept = () => {
      line.last = n
      if (all) this.heardAll(wire, line, lack)
    }
    const isNews = this.write(wire.person, update, { wire, line, accept })
    if (!isNews && !this.unsaved.size) this.tellSaved([wire])
    if (!isNews || !all) return
    for (const other of this.open)
      if (other !== wire && this.lineOf(other).lacks) this.ask(other)
  }

  private turnAway(wire: Wire, line: Line, n: number, code: EditRefusal) {
    this.flush()
    line.refused = true
    const frame: RefusedFrame = { t: "refused", block: DOC, n, code }
    wire.say(frame)
  }

  private lackOf(update: Uint8Array): Lack | null {
    const probe = new Y.Doc()
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(this.doc))
    Y.applyUpdate(probe, update)
    return dropPending(probe)
  }

  private heardAll(wire: Wire, line: Line, what: Lack | null) {
    line.asked = false
    const since = line.lacks?.what === what ? line.lacks.since : Date.now()
    line.lacks = what && { what, since }
    if (what) setTimeout(() => this.giveUp(wire), LOST_MS)
  }

  // The missing characters did not come back.
  private giveUp(wire: Wire) {
    const line = this.lines.get(wire)
    if (!line?.open || !line.lacks || line.asked || line.refused) return
    if (!this.isOver(line)) return
    if (line.lacks.what === "text") this.turnAway(wire, line, line.last, "gap")
    else if (!this.unsaved.size) this.tellSaved([wire])
  }

  private isOver({ lacks }: Line): boolean {
    return Date.now() - (lacks?.since ?? 0) >= LOST_MS
  }

  /**
   * Applies and passes on. Only plain characters wait in memory. Says whether something changed.
   */
  private write(person: string, update: Uint8Array, from?: Sender): boolean {
    const [edit, ...cleanups] = this.listen(() => {
      Y.applyUpdate(this.doc, update)
      dropPending(this.doc)
    })
    if (!edit) {
      from?.accept()
      return false
    }
    const clients = [...Y.parseUpdateMeta(edit).to.keys()]
    const isFresh = clients.some((client) => !this.owners.has(client))
    const { editor } = from?.line ?? this
    const isRaised = editor > this.editor
    const waits = from && !isFresh && !isRaised && !cleanups.length
    // No row relies on one that comes after it.
    if (!waits || this.leans(person, edit)) this.flush()
    for (const client of clients) this.owners.set(client, person)
    if (waits) this.hold(person, edit)
    else
      this.keep([
        { person, update: edit },
        ...cleanups.map((cleanup) => ({ person: SYSTEM, update: cleanup })),
      ])
    from?.accept()
    if (isRaised) {
      this.editor = editor
      this.tellDocs()
    }
    this.tellOpen(packDoc("edit", 0, edit), from?.wire)
    for (const cleanup of cleanups) this.tellOpen(packDoc("edit", 0, cleanup))
    if (!waits) this.tellSaved()
    return true
  }

  /** Whether the edit touches another person's characters that are only in memory. */
  private leans(person: string, edit: Uint8Array): boolean {
    const others = [...this.unsaved].filter(([name]) => name !== person)
    const from = new Map(
      others.flatMap(([, all]) => [
        ...Y.parseUpdateMeta(Y.mergeUpdates(all)).from,
      ]),
    )
    const isNew = (id: unknown) =>
      id instanceof Y.ID && id.clock >= (from.get(id.client) ?? Infinity)
    const { structs, ds } = Y.decodeUpdate(edit)
    return (
      structs.some(
        (s) =>
          s instanceof Y.Item &&
          [s.origin, s.rightOrigin, s.parent].some(isNew),
      ) ||
      [...ds.clients].some(([client, ranges]) =>
        ranges.some(({ clock, len }) =>
          isNew(Y.createID(client, clock + len - 1)),
        ),
      )
    )
  }

  private hold(person: string, edit: Uint8Array) {
    if (!this.unsaved.size) {
      for (const wire of this.open) this.lineOf(wire).owed = true
      this.alarm = setTimeout(() => this.flush(), this.syncMs)
    }
    this.unsaved.set(person, [...(this.unsaved.get(person) ?? []), edit])
  }

  /** Saves what is only in memory, one row per person, and tells everyone. */
  flush() {
    if (!this.unsaved.size) return
    clearTimeout(this.alarm)
    const rows = [...this.unsaved].map(([person, all]) => ({
      ...{ person, update: Y.mergeUpdates(all) },
    }))
    this.unsaved.clear()
    this.keep(rows)
    this.tellSaved()
  }

  private keep(rows: { person: string; update: Uint8Array }[]) {
    this.sum = null
    for (const row of rows) {
      this.log.push(row)
      this.onChange()
    }
  }

  private tellSaved(some = this.open) {
    for (const wire of some) {
      const line = this.lineOf(wire)
      const { asked, refused, lacks, last } = line
      line.owed = false
      if (asked || refused || lacks?.what === "text") continue
      if (lacks && !this.isOver(line)) continue
      wire.say(packDoc("saved", last))
      this.compare(wire)
    }
  }

  private listen(work: () => void): Uint8Array[] {
    const emitted: Uint8Array[] = []
    const listen = (update: Uint8Array) => emitted.push(update)
    this.doc.on("update", listen)
    work()
    this.doc.off("update", listen)
    return emitted
  }

  private lineOf(wire: Wire): Line {
    const line = this.lines.get(wire)
    if (!line) throw new Error("no line")
    return line
  }

  private here(wire: Wire, { id, state, kit }: Line): Here {
    const name = wire.person.replace("user:", "")
    return { id, actor: wire.person, name, level: wire.level, state, kit }
  }

  private canWrite(wire: Wire): boolean {
    return wire.level === "write" && this.lineOf(wire).editor >= this.editor
  }

  /** The connections with the doc open. */
  get open(): Wire[] {
    return [...this.lines].flatMap(([wire, { open }]) => (open ? [wire] : []))
  }

  private tellDoc(wire: Wire) {
    const { editor, gen, toldGen, blocked } = this
    const write = this.canWrite(wire)
    const frame: DocFrame = {
      ...{ t: "doc", write, editor, gen: toldGen ?? gen, blocked },
    }
    wire.say(frame)
  }

  private tellDocs() {
    for (const wire of this.open) this.tellDoc(wire)
  }

  // What the vector has counts as saved. A read-only person hears, and does not answer.
  private ask(wire: Wire) {
    const line = this.lineOf(wire)
    if (line.asked || line.refused) return
    this.flush()
    line.asked = this.canWrite(wire)
    wire.say(packDoc("ask", 0, Y.encodeStateVector(this.doc)))
    this.compare(wire)
  }

  private tellOpen(frame: object | Uint8Array, but?: Wire) {
    for (const wire of this.open) if (wire !== but) wire.say(frame)
  }

  tell(frame: object, but?: Wire) {
    for (const wire of this.lines.keys()) if (wire !== but) wire.say(frame)
  }
}
