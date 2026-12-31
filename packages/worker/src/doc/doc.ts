import {
  type Blocked,
  type BlockState,
  type CallRefusal,
  Close,
  DOC,
  type DocFrame,
  type DocMessage,
  type DocState,
  type EditCall,
  type EditRefusal,
  type FieldFrame,
  fromBase64,
  isEditor,
  type LogEntry,
  MAX_CATCH_UP_BYTES,
  MAX_EDIT_BYTES,
  type Opening,
  packDoc,
  personOf,
  REALTIME,
  type RefusedFrame,
  type SumFrame,
  toBase64,
} from "@netunolabs/relay-contract"
import { Block, type BlockHost } from "../room/block.ts"
import { type Badge, Malformed } from "../room/door.ts"
import type { Author } from "../room/log.ts"
import { refusal } from "../room/refusal.ts"
import { causeOf } from "../telemetry.ts"
import { type Change, changeOf, Unfit } from "./change.ts"
import { Clients } from "./clients.ts"
import { Judge, type Pass } from "./judge.ts"
import { LIMITS, type Limits } from "./limits.ts"
import { type Note, noteOf } from "./note.ts"
import { Ops } from "./ops.ts"
import { type Lack, Page } from "./page.ts"
import { Snapshot } from "./snapshot.ts"
import { MAX_UNSAVED, Unsaved } from "./unsaved.ts"
import { Upkeep } from "./upkeep.ts"

const TTL_MS = 7 * 86_400_000
const SYSTEM: Author = { sub: REALTIME }
// No characters: this is the entry with which the room comes into the document.
const NOTHING = new Uint8Array([0, 0])
// A huge vector would fill the memory when it is read: whoever sends one gets the whole page.
const MAX_VECTOR = 1_000_000
// The charge for rebuilding the page after a `full`: someone who keeps pasting what does not fit
// must not be cut off for it.
const MAX_FULL_COST = 1_000_000
// A new field takes less than this: two names of up to 64 characters and their numbers.
const PLANT_BYTES = 1_000

function editorOf({ data }: LogEntry): number {
  const editor = Number(new TextDecoder().decode(fromBase64(data)))
  return isEditor(editor) ? editor : 0
}

/** The edit in these bytes. */
function changeIn(update: Uint8Array): Change {
  try {
    return changeOf(update)
  } catch (e) {
    throw e instanceof Unfit ? e : new Malformed("not an update")
  }
}

/** The tab that sent the edit, and the number it gave this one. */
interface Sender {
  ws: WebSocket
  n: number
  /** It brings everything the tab has, and may count on characters the room lost. */
  isAll: boolean
}

interface Writing {
  author: Author
  editor: number
  /** Whoever wrote it already has the edit on their screen. */
  from?: Sender
  op?: string
}

/**
 * Checks each edit, passes it on at once and saves from time to time, one entry per author. The
 * Yjs in memory is what is in SQLite, plus `unsaved`.
 */
export class Doc extends Block {
  readonly ttlMs = TTL_MS
  limits: Limits = LIMITS
  /** The lowest editor version that can write here. */
  private editor = 0
  /** The room's clientID in this document. If the document is rebuilt, it gets another. */
  private gen = 0
  private blocked: Blocked | null = null
  private loadedPage: Page | null = null
  /** Whoever made the room throw the page away pays for the next build, up to this much. */
  private spoiler: { person: string; most: number } | null = null
  private readonly clients = new Clients(this.sql)
  private readonly ops = new Ops(this.sql)
  private readonly unsaved = new Unsaved()
  /** The last number that each tab sent and that went in. */
  private readonly last = new WeakMap<WebSocket, number>()
  private readonly snapshot = new Snapshot(this.sql, this.log)
  private readonly judge = new Judge({
    limits: () => this.limits,
    clients: this.clients,
    telemetry: this.host.telemetry,
    dayIsFull: (bytes) => this.host.dayIsFull(bytes),
  })
  private readonly upkeep = new Upkeep({
    sql: this.sql,
    notes: this.notes,
    log: this.log,
    snapshot: this.snapshot,
    telemetry: this.host.telemetry,
    upstream: () => this.host.upstream(),
    limits: () => this.limits,
    host: {
      room: () => this.host.room(),
      alive: () => this.alive,
      acked: () => this.outbox.acked,
      editor: () => this.editor,
      page: () => this.page,
      flush: () => this.flush(),
      discard: () => {
        this.loadedPage = null
      },
      snapped: () => {
        for (const ws of this.members.keys()) this.tellSum(ws)
      },
      atomically: (work) => this.atomically(work),
      gone: (gone) => this.host.gone(DOC, gone),
    },
  })

  constructor(host: BlockHost, n: number) {
    super(host, DOC, n, host.limits().docSyncMs)
  }

  // Only whoever touches the doc pays for the SQLite read: the sweep, or someone who leaves, wakes
  // the room without building the Yjs document.
  private get page(): Page {
    if (this.loadedPage) return this.loadedPage
    const page = this.build()
    if (!page.whole) this.host.telemetry.error("doc-incomplete")
    this.loadedPage = page
    if (this.spoiler)
      this.host.owe(
        this.spoiler.person,
        Math.min(page.effort, this.spoiler.most),
      )
    this.spoiler = null
    return page
  }

  private build(): Page {
    return new Page(this.snapshot.parts())
  }

  // The document is built before the transaction commits: a damaged state leaves the doc closed,
  // and not half open.
  protected override import({ last, snapshot, entries, clients }: BlockState) {
    // A conversation may come without its start. A doc would lose what was in it.
    const headless = last > 0 && !snapshot && entries[0]?.seq !== 1
    if (headless) throw new Error("the first entries are missing")
    if (snapshot) this.snapshot.save(snapshot.upto, fromBase64(snapshot.data))
    for (const e of entries) this.log.insert(e)
    for (const [client, sub] of clients) this.clients.bind(client, { sub })
    const raised = entries.findLast((e) => e.kind === "editor")
    const editor = raised ? editorOf(raised) : (snapshot?.editor ?? 0)
    this.notes.set("editor", editor)
    this.notes.set("sent", snapshot?.upto ?? 0)
    const page = this.build()
    if (!page.whole) throw new Error("the doc is incomplete")
    if (page.weight.exceeds(this.limits.openBytes))
      throw new Error("the doc is too big")
    this.loadedPage = page
  }

  // A document that the room never opened has no clientID of the room yet. Copies know their
  // document by it, and the fields are created with it.
  protected override founded() {
    if (this.clients.ownedBy(SYSTEM.sub) !== null) return
    this.record(SYSTEM, [NOTHING], [this.page.newClient()])
  }

  protected override restored() {
    this.upkeep.restore()
    this.editor = this.notes.get("editor", 0)
    this.gen = this.clients.ownedBy(SYSTEM.sub) ?? 0
    this.blocked = (this.notes.get("blocked", "") || null) as Blocked | null
    this.review()
    this.recall()
  }

  protected override forget() {
    this.unsaved.clear()
    this.loadedPage = null
    this.editor = 0
    this.gen = 0
    this.blocked = null
  }

  // A snapshot or a clientID left behind would bring the deleted doc back for whoever opened it.
  override clear() {
    super.clear()
    for (const table of ["clients", "snapshot", "ops"])
      this.sql.exec(`DELETE FROM ${table}`)
  }

  protected override choreAt(): number | null {
    return this.upkeep.nextAt()
  }

  protected override async chore() {
    this.ops.prune()
    await this.upkeep.run()
  }

  override keptUntil(): number {
    return this.upkeep.keptUntil()
  }

  // The day turns without anyone writing. And the document weighs up to twenty times more in memory
  // than on disk: with nobody in it, it makes way for the rest.
  override sweep() {
    this.review()
    for (const ws of this.members.keys()) this.giveUp(ws)
    if (this.isIdle && this.isStill) this.loadedPage = null
  }

  /**
   * Whether the local snapshot already has everything: the room only needs the document to make
   * another one.
   */
  private get isStill(): boolean {
    return this.log.seq === this.snapshot.upto
  }

  override info(): Record<string, unknown> {
    const { editor, blocked, unsaved, outbox } = this
    const snapshot = { upto: this.snapshot.upto, sent: this.upkeep.sent }
    const pending = outbox.pending + unsaved.size
    return { ...super.info(), pending, editor, blocked, snapshot }
  }

  override get flushAt(): number | null {
    const { since } = this.unsaved
    return since === null ? null : since + this.delay
  }

  override get spentToday(): number {
    return super.spentToday + this.unsaved.bytes
  }

  override flush() {
    const { unsaved, log, upkeep } = this
    if (!unsaved.size) return
    try {
      this.atomically(() => {
        for (const { author, at, edit } of unsaved.merged()) {
          upkeep.wrote(edit.byteLength)
          log.append("update", author, edit, [], at)
        }
      })
    } catch (e) {
      return this.lose(e)
    }
    unsaved.clear()
    this.tellAllSaved()
  }

  // Nobody heard that this was saved. Whoever wrote it comes back with everything, at the pace of a
  // reconnect, and the others forget what they only saw.
  private lose(e: unknown) {
    this.host.telemetry.error("write-failed", { error: causeOf(e) })
    const writers = [...this.unsaved.writers]
    this.unsaved.clear()
    this.loadedPage = null
    for (const ws of writers)
      this.host.drop(ws, Close.unavailable, "write failed")
    this.recall()
  }

  /** The memory was lost: each tab that sent or saw something from it says again what it has. */
  private recall() {
    for (const ws of this.members.keys()) {
      const who = this.host.who(ws)
      if (!who || !noteOf(who).owed) continue
      this.mark(ws, { owed: false, asked: false, lacks: null })
      this.host.guard(ws, () => this.ask(ws))
    }
  }

  private tellAllSaved() {
    for (const ws of this.members.keys()) this.tellSaved(ws)
  }

  // Only with the transaction done and nothing in memory. Cloudflare holds the frame until the disk
  // confirms.
  private tellSaved(ws: WebSocket) {
    const who = this.host.who(ws)
    if (!who) return
    const { owed, asked, refused, lacks } = noteOf(who)
    if (owed) this.mark(ws, { owed: false })
    if (asked || refused || lacks?.what === "text") return
    if (lacks && !this.isOver(lacks)) return
    this.host.send(ws, who, packDoc("saved", this.last.get(ws) ?? 0))
    this.tellSum(ws)
  }

  private isOver({ since }: NonNullable<Note["lacks"]>): boolean {
    return Date.now() - since >= this.limits.lostMs
  }

  /** Its `all` went in, and this was left out, or nothing was. */
  private heardAll(ws: WebSocket, what: Lack | null) {
    const { lacks } = this.noteIn(ws)
    const since = lacks?.what === what ? lacks.since : Date.now()
    this.mark(ws, { asked: false, lacks: what && { what, since } })
  }

  // Characters the room lost only come back in an `all`, and each round brings something more.
  private askAgain(from: WebSocket) {
    for (const ws of this.members.keys())
      if (ws !== from && this.noteIn(ws).lacks)
        this.host.guard(ws, () => this.ask(ws))
  }

  // The missing characters did not come back: what was written around them becomes unmerged text.
  // An edit that only deleted them is repeated if they return.
  private giveUp(ws: WebSocket) {
    const who = this.host.who(ws)
    if (!who) return
    const { asked, refused, lacks } = noteOf(who)
    if (!lacks || asked || refused || !this.isOver(lacks)) return
    if (lacks.what === "text")
      this.turnAway(ws, who, this.last.get(ws) ?? 0, "gap")
    else if (!this.unsaved.size) this.tellSaved(ws)
  }

  // A new document on this connection starts over: what it owed from the other one stops counting.
  protected override entered(
    ws: WebSocket,
    { maxEditor = Infinity }: Badge,
    opening: Opening | null,
  ) {
    if (!opening) throw new Error("not an opening")
    const { n, vector } = opening
    const editor = Math.min(opening.editor, maxEditor)
    const fresh = { asked: false, refused: false, lacks: null }
    this.mark(ws, { open: true, editor, ...fresh })
    this.last.delete(ws)
    this.review()
    this.tellDoc(ws)
    this.answer(ws, n, vector)
    if (this.canWrite(ws)) this.ask(ws)
    else this.tellSum(ws)
  }

  protected override left(ws: WebSocket) {
    this.mark(ws, { open: false })
  }

  private noteIn(ws: WebSocket): Note {
    return noteOf(this.host.who(ws) ?? {})
  }

  private mark(ws: WebSocket, change: Partial<Note>) {
    const who = this.host.who(ws)
    if (!who) return
    this.host.remember(ws, { ...who, doc: { ...noteOf(who), ...change } })
  }

  private canWrite(ws: WebSocket): boolean {
    const who = this.host.who(ws)
    return who?.level === "write" && noteOf(who).editor >= this.editor
  }

  private tellDoc(ws: WebSocket) {
    const who = this.host.who(ws)
    if (!who) return
    const { editor, gen, blocked } = this
    const write = this.canWrite(ws)
    const frame: DocFrame = { t: "doc", write, editor, gen, blocked }
    this.host.send(ws, who, JSON.stringify(frame))
  }

  private tellAll() {
    for (const ws of this.members.keys()) this.tellDoc(ws)
  }

  // A request of a few bytes brings the whole doc. The first one of each connection is free, and
  // the others count towards the person's volume.
  private answer(ws: WebSocket, n: number, vector: Uint8Array) {
    const who = this.host.who(ws)
    if (!who) return
    const { byteLength: size } = vector
    const known = size > 0 && size <= MAX_VECTOR ? vector : undefined
    const state = this.stateSince(known)
    if (noteOf(who).answered) this.host.owe(personOf(who), state.byteLength)
    this.mark(ws, { answered: true })
    this.host.send(ws, who, packDoc("all", n, state))
  }

  private stateSince(vector?: Uint8Array): Uint8Array {
    const { page } = this
    try {
      return page.state(vector)
    } catch (e) {
      throw vector ? new Malformed("not a vector") : e
    }
  }

  // Never to someone who still has something to give back: the tab would swap its page, which holds
  // the missing characters, for the room's.
  private tellSum(ws: WebSocket) {
    const who = this.host.who(ws)
    const sum = this.isStill ? this.snapshot.sum() : ""
    if (!sum || !who || (noteOf(who).asked && this.canWrite(ws))) return
    const frame: SumFrame = { t: "sum", sum }
    this.host.send(ws, who, JSON.stringify(frame))
  }

  // One request at a time: each edit that arrives before the answer would also have a gap, and each
  // answer brings everything again.
  private ask(ws: WebSocket) {
    const { asked, refused } = this.noteIn(ws)
    if (asked || refused) return
    // What the vector has counts as saved.
    this.flush()
    const who = this.host.who(ws)
    if (!who) return
    // A read-only person does not answer, and only needs to know how far it is saved.
    this.mark(ws, { asked: this.canWrite(ws) })
    this.host.send(ws, who, packDoc("ask", 0, this.page.vector()))
    this.tellSum(ws)
  }

  received(ws: WebSocket, who: Badge, message: DocMessage) {
    if (message.t !== "edit" && message.t !== "all") return
    if (who.level !== "write")
      return this.host.drop(ws, Close.forbidden, "read only")
    if (noteOf(who).refused || !this.canWrite(ws)) return
    try {
      this.take(ws, who, message)
    } catch (e) {
      if (!(e instanceof Unfit)) throw e
      this.turnAway(ws, who, message.n, e.why)
    }
  }

  private take(ws: WebSocket, who: Badge, { t, n, data }: DocMessage) {
    const isAll = t === "all"
    const max = isAll ? MAX_CATCH_UP_BYTES : MAX_EDIT_BYTES
    if (data.byteLength > max) throw new Unfit("too_big")
    const verdict = this.judge.check(this.page, who, changeIn(data), isAll)
    if (verdict.flaw === null) return this.keep({ ws, n, isAll }, who, verdict)
    if (verdict.flaw !== "gap") throw new Unfit(verdict.flaw)
    // What it sends while it waits also counts on what is missing.
    if (noteOf(who).lacks?.what !== "text") this.ask(ws)
  }

  private keep(from: Sender, who: Badge, pass: Pass) {
    const { sub, by } = who
    const author = { sub, ...(by ? { by } : {}) }
    try {
      const { editor } = noteOf(who)
      this.write({ author, editor, from }, pass)
    } catch (e) {
      if (e instanceof Unfit) throw e
      // The edit is not to blame: the person comes back with it and tries again.
      this.host.telemetry.error("write-failed", { error: causeOf(e) })
      this.host.drop(from.ws, Close.unavailable, "write failed")
    }
  }

  private turnAway(ws: WebSocket, who: Badge, n: number, code: EditRefusal) {
    // Before it hears the no, it hears that what came before is saved.
    this.flush()
    this.mark(ws, { refused: true })
    const frame: RefusedFrame = { t: "refused", block: DOC, n, code }
    this.host.send(ws, who, JSON.stringify(frame))
    this.host.telemetry.info("edit-refused", { actor: who.sub, code })
  }

  private canPlant(field: string): boolean {
    const { page, limits } = this
    const { share } = page.doc
    if (!share.has(field) && share.size >= limits.names) return false
    // Emptying and planting again in a loop would write forever.
    if (share.has(field) && this.host.dayIsFull(0)) return false
    // Above what the room opens, one more field would lock the doc when the room went cold.
    if (page.weight.exceeds(limits.openBytes - PLANT_BYTES)) return false
    return page.hasRoomFor([field])
  }

  // Two people who type the first character together need to land in the same editor block: the
  // room is the one that creates it.
  plant(
    ws: WebSocket,
    who: Badge,
    { field, seed }: Pick<FieldFrame, "field" | "seed">,
  ) {
    if (!this.canWrite(ws) || !this.page.isBlank(field)) return
    if (!this.canPlant(field)) {
      const frame: RefusedFrame = {
        ...{ t: "refused", block: DOC, field, code: "limited" },
      }
      return this.host.send(ws, who, JSON.stringify(frame))
    }
    this.flush()
    try {
      const planted = this.atomically(() => {
        const emitted = this.page.plant(field, seed, this.gen)
        this.record(SYSTEM, emitted, [])
        return emitted
      })
      for (const update of planted) this.broadcast(packDoc("edit", 0, update))
      this.tellAllSaved()
    } catch (e) {
      this.loadedPage = null
      this.host.telemetry.error("write-failed", { error: causeOf(e) })
      this.host.drop(ws, Close.unavailable, "write failed")
    }
  }

  /** Applies, passes on and saves, now or in a moment. Returns the number of the last entry. */
  private write(writing: Writing, pass: Pass): number {
    const { page } = this
    try {
      return this.save(page, writing, pass)
    } catch (e) {
      // Yjs would go on with this edit in memory: the page is rebuilt from SQLite, which needs to
      // have the others.
      this.loadedPage = null
      if (e instanceof Unfit) {
        const isHonest = e.why === "full" || e.why === "day"
        const most = isHonest ? MAX_FULL_COST : Infinity
        this.spoiler = { person: personOf(writing.author), most }
      }
      this.flush()
      throw e
    } finally {
      this.host.owe(personOf(writing.author), page.effort)
    }
  }

  private save(page: Page, writing: Writing, { change, fresh }: Pass): number {
    const { author, editor, from, op } = writing
    const emitted = page.apply(change, this.limits, from?.isAll)
    this.upkeep.worked(page.effort)
    const bytes = emitted.reduce((sum, u) => sum + u.byteLength, 0)
    if (change.structs.length && this.host.dayIsFull(bytes))
      throw new Unfit("day")
    const [edit, ...cleanups] = emitted
    const raised = edit !== undefined && editor > this.editor
    // Only plain characters wait: the owner of a new clientID has to be saved before anyone sees
    // what they wrote.
    const isPlain = !raised && !fresh.length && !cleanups.length
    const waits = from && edit && isPlain && bytes <= MAX_UNSAVED
    // No entry may count on one that comes after it.
    if (edit && !(waits && this.unsaved.takes(author, edit))) this.flush()
    if (this.loadedPage !== page) throw new Error("the page was lost")
    let { seq } = this.log
    if (waits) this.hold(author, edit, from.ws)
    else
      this.atomically(() => {
        if (raised) this.raise(author, editor)
        seq = this.record(author, emitted, fresh)
        if (op) this.ops.done(op, seq)
      })
    if (from) this.last.set(from.ws, from.n)
    if (from?.isAll) this.heardAll(from.ws, page.lack)
    if (raised) this.editor = editor
    // Before the edit: an old editor would delete from the screen a block it does not know.
    if (raised) this.tellAll()
    if (edit) this.broadcast(packDoc("edit", 0, edit), from?.ws)
    for (const cleanup of cleanups) this.broadcast(packDoc("edit", 0, cleanup))
    if (edit) this.review()
    if (edit && !waits) this.tellAllSaved()
    // Repeated, it left nothing, but what it repeats may still be only in memory.
    if (!edit && from && !this.unsaved.size) this.tellSaved(from.ws)
    if (edit && from?.isAll) this.askAgain(from.ws)
    return seq
  }

  private hold(author: Author, edit: Uint8Array, from: WebSocket) {
    if (!this.unsaved.size) {
      for (const ws of this.members.keys()) this.mark(ws, { owed: true })
      this.host.wakeIn(this.delay)
    }
    this.unsaved.add(author, edit, from)
  }

  // What goes to the log is what Yjs emitted, and not what arrived: a repeated edit leaves no
  // entry.
  private record(
    author: Author,
    [edit, ...cleanups]: Uint8Array[],
    fresh: number[],
  ): number {
    if (!edit) return this.log.seq
    for (const client of fresh) this.clients.bind(client, author, Date.now())
    const seq = this.append("update", author, edit, fresh)
    for (const cleanup of cleanups) this.append("update", SYSTEM, cleanup)
    return seq
  }

  private raise(author: Author, editor: number) {
    this.append("editor", author, String(editor))
    this.notes.set("editor", editor)
  }

  protected override append(
    ...row: Parameters<Block["append"]>
  ): ReturnType<Block["append"]> {
    this.upkeep.wrote(row[2].length)
    return super.append(...row)
  }

  // It warns before the limit and only goes back with some slack: a doc at the limit does not keep
  // blinking.
  private review() {
    const blocked = this.tightest()
    if (blocked === this.blocked) return
    this.blocked = blocked
    this.notes.set("blocked", blocked ?? "")
    const { telemetry } = this.host
    if (blocked) telemetry.error("doc-blocked", { code: blocked })
    else telemetry.info("doc-unblocked")
    this.tellAll()
  }

  private tightest(): Blocked | null {
    const edge = this.blocked ? 0.97 : 0.99
    if (this.isFull(edge)) return "full"
    return this.host.dayShare() > edge ? "day" : null
  }

  private isFull(edge: number): boolean {
    const { loadedPage: page, limits } = this
    if (!page) return this.blocked === "full"
    return (
      page.weight.isCrowded(edge * limits.items) ||
      page.weight.exceeds(edge * limits.stateBytes)
    )
  }

  override state(): DocState {
    this.flush()
    const { page, editor } = this
    const data = toBase64(page.state())
    return { seq: this.log.seq, editor, data, text: page.text() }
  }

  /**
   * The API changes the minimum, downwards too: after a rollback, the old one would lock
   * everyone.
   */
  setEditor(editor: number) {
    if (editor === this.editor) return
    this.flush()
    const all = [...this.members.keys()]
    const locked = all.filter((ws) => !this.canWrite(ws))
    this.atomically(() => this.raise(SYSTEM, editor))
    this.editor = editor
    this.tellAll()
    // Whoever can write again has what the room ignored in the meantime.
    for (const ws of locked) {
      this.mark(ws, { asked: false })
      if (this.canWrite(ws)) this.ask(ws)
    }
  }

  /** An edit requested by the API. */
  edit(call: EditCall): Response {
    const { op, actor: sub, by, name, iat, editor, update } = call
    const { host } = this
    const author = { sub, ...(by ? { by } : {}) }
    const stale = host.isStale(author, iat)
    if (stale) return refusal(stale)
    const known = this.ops.seqOf(op)
    if (known !== null) return Response.json({ seq: known, repeated: true })
    if (editor < this.editor) return refusal("outdated")
    if (!host.charge(personOf(author), update.length)) return refusal("limited")
    // The entry in the answer counts on everything that came before it.
    this.flush()
    try {
      const verdict = this.judge.check(this.page, author, this.read(update))
      if (verdict.flaw) return refusal(verdict.flaw)
      const seq = this.write({ author, editor, op }, verdict)
      if (by) {
        const shown = {
          actor: sub,
          by,
          name,
          iat,
          presence: call.presence ?? {},
        }
        host.wrote(shown, this.limits.guestMs)
      }
      return Response.json({ seq })
    } catch (e) {
      return refusal(this.causeOfRefusal(e))
    }
  }

  private read(update: string): Change {
    let bytes: Uint8Array
    try {
      bytes = fromBase64(update)
    } catch {
      throw new Malformed("not base64")
    }
    if (bytes.byteLength > MAX_CATCH_UP_BYTES) throw new Unfit("too_big")
    return changeIn(bytes)
  }

  private causeOfRefusal(e: unknown): CallRefusal {
    if (e instanceof Unfit) return e.why
    if (e instanceof Malformed) return "malformed"
    this.host.telemetry.error("write-failed", { error: causeOf(e) })
    return "unavailable"
  }
}
