import {
  type Block,
  type Blocked,
  DOC,
  type DocFrame,
  type DocMessage,
  type Level,
  MAX_CATCH_UP_BYTES,
  MAX_EDIT_BYTES,
  type OpenRefusal,
  packDoc,
  packOpen,
  type RefusedFrame,
  sumOf,
} from "@netunolabs/relay-contract"
import * as Y from "yjs"
import type { BlockFrame } from "../frames.ts"
import { restOf } from "../rest.ts"
import type { Room, RoomBlock } from "../room.ts"
import {
  type ClosedReason,
  isFinal,
  type ReadonlyReason,
  type RoomStatus,
} from "../status.ts"
import { DocAwareness } from "./awareness.ts"
import {
  advance,
  type Clocks,
  clockOf,
  clocksOf,
  covers,
  type Deletes,
  hasUnsent,
  type Ledger,
  reachOf,
} from "./clocks.ts"
import { type Cursor, idsOf } from "./cursor.ts"
import { Fields, fieldsOf, isBlank } from "./fields.ts"
import type { Writer } from "./guard.ts"
import type { Restarts } from "./restarts.ts"
import type { UnmergedReason } from "./unmerged.ts"
import {
  type Excerpt,
  overwrittenBy,
  type Reading,
  unsentIn,
} from "./unsent.ts"

// The cursor goes after the edit that moved it: before, it would point to what nobody has.
const CURSOR_MS = 30
// The room accepts 60 messages per second from each person, over all their tabs.
const EDIT_GAP_MS = 20
// The room's alarm can be late, and after 10 s of silence the room sleeps and forgets what it did
// not save.
const PATIENCE_MS = 5_000
// Between one character and the next the room may have saved everything, and the notice on the
// screen would blink.
const CALM_MS = 2_000

/** What the connection tells whoever takes care of the document. */
export interface DocEvents {
  /** Something the screen shows changed. */
  onChange(): void
  /** The room has more than before. */
  onConfirmed(): void
  onOpened(frame: DocFrame, level: Level): void
  /** The person is now read-only, and the room has not said anything else yet. */
  onLocked(): void
  /** Someone deleted the block that held this text, which the room did not have. */
  onOverwritten(excerpts: Excerpt[]): void
  /** This field did not fit in the doc. */
  onFieldRefused(field: string): void
  /**
   * This document is unusable, and stops talking to the room. Without a reason, the room has
   * everything in it, and only the screen changes.
   */
  onSpoiled(why: UnmergedReason | null): void
  /** The room stopped for good, or the doc was deleted. */
  onDenied(reason: ClosedReason): void
}

export interface DocProviderOptions {
  room: Room
  events: DocEvents
  reading: Reading
  /** The fields with an open editor, and the block each one starts with. */
  fields: ReadonlyMap<string, string>
  /** The editor version of this tab. */
  editor: number
  /** What this browser's copy knows. */
  ledger: Ledger
  gen: number | null
  copy: { level: Level; editor: number }
  /** It has something the room did not confirm. */
  dirty: boolean
  restarts: Restarts
}

/** Joins the edits without passing the limit of one. */
function* packed(edits: readonly Uint8Array[]): Generator<Uint8Array> {
  let [batch, bytes]: [Uint8Array[], number] = [[], 0]
  for (const edit of edits) {
    if (batch.length && bytes + edit.byteLength > MAX_EDIT_BYTES) {
      yield Y.mergeUpdates(batch)
      ;[batch, bytes] = [[], 0]
    }
    batch.push(edit)
    bytes += edit.byteLength
  }
  if (batch.length) yield Y.mergeUpdates(batch)
}

/** When the browser has nothing else to do, if it can tell. */
function whenIdle(work: () => void) {
  const { requestIdleCallback: idle } = globalThis as Partial<typeof globalThis>
  if (idle) idle(work)
  else work()
}

function copied(doc: Y.Doc): Y.Doc {
  const copy = new Fields()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

/** A Yjs document against a room's doc. It starts stopped, and stops for good only once. */
export class DocProvider implements Writer, RoomBlock {
  /** @internal */
  readonly block: Block = DOC
  readonly doc: Y.Doc
  /** @internal After entering the room, which owns the connection itself. */
  status: RoomStatus = { phase: "connecting" }
  blocked: Blocked | null = null
  /** @internal This connection already got everything the room has. */
  synced = false
  /** @internal The room answers: it already sent the doc, or will send it again. */
  online = false
  /** Some connection already brought everything to this document. */
  private isWhole = false
  private readonly options: DocProviderOptions
  private readonly ledger: Ledger
  private readonly events: DocEvents
  private readonly awarenesses = new Map<string, DocAwareness>()
  /** The field that has this tab's cursor. */
  private focus: string | null = null
  /** The fields the room did not let start. */
  private readonly refused = new Set<string>()
  /** The ones waiting to start on this connection: asking again would only repeat the refusal. */
  private readonly asked = new Set<string>()
  private detach: (() => void) | null = null
  private level: Level
  private gen: number | null
  /** The person can write. Locked until someone says otherwise. */
  private free: boolean
  private halted = false
  /** The number of the current request: what arrives before its answer belongs to another. */
  private opened = 0
  /** The room has everything from here: each edit can go by itself. */
  private flowing = false
  /** Some changes did not go in any message. */
  private dirty: boolean
  private sent = 0
  private acked = 0
  /** The last message that carried a change. */
  private due = 0
  private readonly inFlight = new Map<number, Clocks>()
  /**
   * What came from other people and the room has not said it saved: if the room crashes, it is
   * lost.
   */
  private readonly provisional: Clocks = new Map()
  private queue: Uint8Array[] = []
  /** When the doc came whole from the room. Zero: something changed since then. */
  private cameAt = 0
  /** What the incoming edit says it deleted: the room had all of it. */
  private named: Deletes = Y.createDeleteSet()
  /**
   * Why this document will give way to another, as soon as the room says what it already has from
   * it.
   */
  private doom: UnmergedReason | null = null
  /** The sum the room gave for the doc, until this tab compares it. */
  private sum: string | null = null
  private flushedAt = 0
  private flushing: ReturnType<typeof setTimeout> | undefined
  private pointing: ReturnType<typeof setTimeout> | undefined
  private waiting: ReturnType<typeof setTimeout> | undefined
  private calming: ReturnType<typeof setTimeout> | undefined

  /** @internal */
  constructor(doc: Y.Doc, options: DocProviderOptions) {
    const { ledger, copy } = options
    this.doc = doc
    this.options = options
    this.ledger = ledger
    this.events = options.events
    this.gen = options.gen
    this.level = copy.level
    // An old editor would delete from the copy the blocks it does not know.
    this.free = copy.level === "write" && copy.editor <= options.editor
    this.dirty = options.dirty
    doc.on("update", this.onUpdate)
    doc.on("afterTransaction", this.onTransaction)
  }

  /** Who is in this field, in the format the editor reads. */
  awareness(field: string): DocAwareness {
    const known = this.awarenesses.get(field)
    if (known) return known
    const made = new DocAwareness(this.doc, field)
    made.on("change", (_: unknown, origin: unknown) => {
      if (origin === "local") this.onCursor(field)
    })
    const { peers, me } = this.options.room.presence
    made.show(peers, me)
    this.awarenesses.set(field, made)
    return made
  }

  canWrite(): boolean {
    return this.free && !this.halted && !this.doom
  }

  /**
   * @internal There is something here from this person, in this tab or another, that the room did
   * not say it saved.
   */
  get pending(): boolean {
    return this.owes || hasUnsent(this.doc, this.ledger)
  }

  /** This tab changed something the room did not say it saved. */
  private get owes(): boolean {
    return this.dirty || this.queue.length > 0 || this.acked < this.due
  }

  /** @internal For a moment now, nobody has changed anything this tab waits to see saved. */
  get isCalm(): boolean {
    return this.calming === undefined
  }

  /**
   * @internal Why nobody can write in this field, or null. `blank`: it is empty and has not started
   * yet.
   */
  lockOf(field: string): "readonly" | "blank" | "refused" | null {
    if (!this.canWrite()) return "readonly"
    if (!isBlank(this.doc, field)) return null
    return this.refused.has(field) ? "refused" : "blank"
  }

  /**
   * @internal There is something to show in this field, or the room told a read-only person that
   * there is nothing.
   */
  shows(field: string): boolean {
    return !isBlank(this.doc, field) || (this.isWhole && !this.free)
  }

  /** @internal */
  connect() {
    const { room } = this.options
    this.opened = room.nextOpening()
    const detach = room.attach(this)
    // The room may have stopped already, and then this document never started.
    if (this.halted) detach()
    else this.detach = detach
  }

  /** @internal Nothing else leaves or arrives here. The document stays as it is. */
  halt() {
    this.mute()
    const { detach } = this
    this.detach = null
    detach?.()
  }

  private mute() {
    if (this.halted) return
    this.halted = true
    clearTimeout(this.flushing)
    clearTimeout(this.waiting)
    clearTimeout(this.calming)
    this.calming = undefined
    this.hideCursor()
  }

  /** @internal */
  destroy() {
    this.halt()
    this.doc.off("update", this.onUpdate)
    this.doc.off("afterTransaction", this.onTransaction)
    for (const awareness of this.awarenesses.values()) awareness.destroy()
  }

  /** @internal An editor opened. A field that does not exist yet starts now, if it can. */
  plant() {
    if (!this.flowing || !this.canWrite()) return
    const { asked, options } = this
    const blank = new Map(
      [...options.fields].filter(([field]) => this.lockOf(field) === "blank"),
    )
    for (const field of asked) if (!blank.has(field)) asked.delete(field)
    const fresh = [...blank].filter(([field]) => !asked.has(field))
    // Without the deletion that emptied it, the room would see a full field and do nothing.
    if (fresh.length && this.queue.length) return this.flush()
    for (const [field, seed] of fresh)
      if (this.tell(JSON.stringify({ t: "field", field, seed })))
        asked.add(field)
  }

  /** @internal Sends now what was waiting. */
  flush = () => {
    clearTimeout(this.flushing)
    this.flushing = undefined
    const { queue } = this
    this.queue = []
    if (!queue.length || this.halted) return
    this.flushedAt = Date.now()
    // Without this the room would see a gap: what is missing goes along, when the room asks.
    if (!this.flowing) this.dirty = true
    else
      for (const edit of packed(queue)) {
        if (edit.byteLength > MAX_EDIT_BYTES) {
          this.dirty = true
          return this.retire("too_big")
        }
        this.say("edit", edit, reachOf(edit))
      }
    this.plant()
    this.point()
    this.events.onChange()
  }

  /** @internal Asks the room to save now what this tab sent. */
  save = () => {
    clearTimeout(this.waiting)
    this.waiting = undefined
    if (this.synced && this.owes) this.tell(JSON.stringify({ t: "save" }))
  }

  // Asking from what is confirmed brings back what the room saved without the notice arriving. This
  // browser's copy may have less.
  private known(): Uint8Array {
    const both: Clocks = new Map()
    for (const [client, clock] of clocksOf(this.doc)) {
      const sure = Math.min(clock, clockOf(this.ledger.confirmed, client))
      if (sure) both.set(client, sure)
    }
    return Y.encodeStateVector(both)
  }

  /** @internal */
  opening() {
    const { editor } = this.options
    return packOpen({ n: this.opened, editor, vector: this.known() })
  }

  /** @internal */
  leveled(level: Level) {
    if (level === "read") this.lock()
  }

  /** @internal */
  dropped() {
    if (this.halted) return
    this.reset()
    this.events.onChange()
  }

  // Reconnecting is a new request: an answer to the old one may still be on its way.
  private reset() {
    this.dirty = this.owes
    this.queue = []
    this.synced = this.online = false
    this.flowing = false
    this.inFlight.clear()
    this.provisional.clear()
    this.refused.clear()
    this.asked.clear()
    this.hideCursor()
    this.opened = this.options.room.nextOpening()
    this.status = { phase: "connecting" }
  }

  /** @internal */
  ended(reason: ClosedReason) {
    if (this.halted) return
    this.reset()
    this.mute()
    this.events.onDenied(reason)
    this.halt()
  }

  // The other refusals pass, and the room asks again by itself.
  /** @internal */
  shut(code: OpenRefusal) {
    if (isFinal(code)) this.ended(code)
    else this.dropped()
  }

  /** @internal */
  blamed() {
    this.spoil("malformed")
  }

  /** @internal */
  people() {
    const { peers, me } = this.options.room.presence
    for (const awareness of this.awarenesses.values()) awareness.show(peers, me)
  }

  /** @internal */
  received(frame: BlockFrame) {
    if (this.halted) return
    // Before this request's `all`, only `doc` counts: the other frames are about the previous
    // document.
    if (frame.t === "doc") this.turn(frame)
    else if (!this.synced) return
    else if (frame.t === "refused") this.turnedAway(frame)
    else if (frame.t === "sum" && this.isEven()) {
      this.sum = frame.sum
      whenIdle(this.compare)
    }
    if (!this.halted) this.events.onChange()
  }

  /** @internal */
  read({ t, n, data }: DocMessage) {
    if (this.halted) return
    if (!this.synced) {
      if (t !== "all" || n !== this.opened) return
      this.catchUp(data)
    } else if (t === "ask") this.answer(data)
    else if (t === "saved") this.settle(n)
    else {
      this.take(data)
      advance(this.provisional, reachOf(data))
      this.plant()
    }
    if (!this.halted) this.events.onChange()
  }

  // Yjs throws at the end, with everything already in the document, the error of whoever shows it.
  // Stopping here would leave the tab out of the room.
  private take(data: Uint8Array) {
    this.named = Y.decodeUpdate(data).ds
    try {
      Y.applyUpdate(this.doc, data, this)
    } catch (e) {
      console.error("relay: the code that shows the doc threw an error", e)
    }
  }

  private turnedAway(frame: RefusedFrame) {
    if ("n" in frame) return this.retire(frame.code)
    if (!("field" in frame)) return
    this.refused.add(frame.field)
    this.events.onFieldRefused(frame.field)
  }

  /** This tab has everything the room sent, and nothing else. */
  private isEven(): boolean {
    return this.synced && !this.halted && !this.owes
  }

  private compare = () => {
    const { sum, doc, options } = this
    const { restarts } = options
    this.sum = null
    if (sum === null || !this.isEven()) return
    const isSame = sumOf(fieldsOf(doc)) === sum
    if (restarts.heals(isSame, this.cameAt)) this.startOver(null)
  }

  private turn(frame: DocFrame) {
    this.level = this.options.room.canWrite ? "write" : "read"
    // Zero means the room does not know, not another document.
    if (frame.gen && this.gen !== null && this.gen !== frame.gen)
      return this.spoil("rebuilt")
    const opens = frame.write && !this.free
    // What an old editor did by itself, while locked, cannot go when it unlocks.
    if (opens && (this.ledger.strays.any || this.isTooOld()))
      return this.retire("editor")
    this.gen = frame.gen || this.gen
    this.blocked = frame.blocked
    if (!frame.write) this.lock()
    this.free = frame.write
    this.events.onOpened(frame, this.level)
    if (!this.synced) return
    // The room ignores what it gets after this frame: `all` says what got in before.
    if (!frame.write && this.owes) return this.reopen()
    if (opens || !frame.write) this.flowing = frame.write
    this.enterPhase()
    this.plant()
  }

  private isTooOld(): boolean {
    return this.options.copy.editor > this.options.editor
  }

  private reason(): ReadonlyReason {
    return this.level === "read" ? "permission" : "editor"
  }

  private lock() {
    if (!this.free) return
    this.dirty = this.owes
    this.queue = []
    this.free = false
    this.asked.clear()
    this.events.onLocked()
    this.events.onChange()
  }

  private enterPhase() {
    this.status = this.free
      ? { phase: "live" }
      : { phase: "readonly", reason: this.reason() }
  }

  /**
   * This document is unusable, and what the room already has from it must not become unmerged text.
   */
  private retire(why: UnmergedReason) {
    this.doom = why
    // If it has not received everything yet, the answer is already on its way.
    if (this.synced) this.reopen()
  }

  private reopen() {
    this.reset()
    this.online = true
    this.options.room.reopen(this)
    this.events.onChange()
  }

  private spoil(why: UnmergedReason) {
    if (this.halted) return
    this.options.restarts.count()
    this.startOver(why)
  }

  // Leaving the room comes last: it tells the screen, and a listener may close the doc before
  // anyone knows something must be put away.
  private startOver(why: UnmergedReason | null) {
    this.mute()
    this.status = { phase: "connecting" }
    this.events.onSpoiled(why)
    this.halt()
  }

  private confirm(clocks: Iterable<[number, number]>) {
    advance(this.ledger.confirmed, clocks)
    this.events.onConfirmed()
  }

  // Counts for what this tab sent up to `n`, and for everything it received until now.
  private settle(n: number) {
    const { inFlight, provisional } = this
    this.acked = Math.max(this.acked, n)
    for (const [sent, clocks] of inFlight) {
      if (sent > n) continue
      inFlight.delete(sent)
      advance(provisional, clocks)
    }
    this.confirm(provisional)
    provisional.clear()
    clearTimeout(this.waiting)
    this.waiting = undefined
    this.wait()
  }

  private wait() {
    if (this.owes) this.waiting ??= setTimeout(this.save, PATIENCE_MS)
  }

  private tell(data: string | Uint8Array<ArrayBuffer>): boolean {
    return !this.halted && this.options.room.sendAs(this, data)
  }

  private say(t: "all" | "edit", data: Uint8Array, clocks: Clocks) {
    if (!this.tell(packDoc(t, ++this.sent, data))) {
      this.dirty = true
      return
    }
    this.due = this.sent
    this.inFlight.set(this.sent, clocks)
    this.wait()
  }

  private answer(theirs: Uint8Array) {
    const { doc, ledger } = this
    const known = Y.decodeStateVector(theirs)
    // What only passed through here may be lost: what counts is in the vector.
    this.provisional.clear()
    this.confirm(known)
    if (!this.canWrite()) return
    // The characters the room lost from other people, they send themselves.
    const others = [...clocksOf(doc)].filter(([id]) => !ledger.mine.has(id))
    advance(known, others)
    const all = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(known))
    if (all.byteLength > MAX_CATCH_UP_BYTES) return this.spoil("too_big")
    const { due, pending } = this
    this.queue = []
    this.dirty = false
    this.flowing = true
    this.say("all", all, reachOf(all))
    // With nothing new, it only proves that both sides have the same.
    if (!pending) this.due = due
    // Only now: a field that started here before the answer would be planted again.
    this.plant()
    this.point()
  }

  // Whoever deleted the block while I was away also took what I wrote in it, and Yjs does not say
  // so.
  private catchUp(data: Uint8Array) {
    const { ledger, doc } = this
    const isBlank = doc.store.clients.size === 0
    advance(ledger.confirmed, reachOf(data))
    const before = hasUnsent(doc, ledger) ? copied(doc) : null
    const isStuck = !this.free && this.owes
    const ahead = isStuck && this.isAhead(Y.decodeUpdate(data).ds)
    // Before the `update`: its row on disk already counts this text as deleted.
    if (before) doc.once("afterTransaction", () => this.offer(before))
    this.take(data)
    if (isBlank) this.cameAt = Date.now()
    this.synced = this.online = this.isWhole = true
    this.events.onConfirmed()
    if (this.doom || ahead) return this.spoil(this.doom ?? this.reason())
    // The room asks a read-only person for nothing, and no answer would come to say it is safe.
    if (!this.free) {
      this.dirty = false
      this.due = this.acked
      this.point()
    }
    this.enterPhase()
  }

  private offer(before: Y.Doc) {
    const { doc, ledger, options } = this
    const gone = Y.createDeleteSetFromStructStore(doc.store)
    const lost = unsentIn(before, ledger, options.reading, (id) =>
      Y.isDeleted(gone, id),
    )
    before.destroy()
    if (lost.length) this.events.onOverwritten(lost)
  }

  // Before applying: the room sends everything it knows as deleted, and what is left over is from
  // here.
  private isAhead(theirs: Deletes): boolean {
    const { doc, ledger } = this
    if (hasUnsent(doc, ledger)) return true
    const known = Y.mergeDeleteSets([theirs, ledger.strays.deleted])
    return !covers(known, Y.createDeleteSetFromStructStore(doc.store))
  }

  private onUpdate = (update: Uint8Array, origin: unknown) => {
    // The sum the room sent does not count this change.
    this.sum = null
    // What the editor changes while locked, it would change again in the next document.
    if (origin !== this && !this.canWrite())
      return this.ledger.strays.add(update)
    this.cameAt = 0
    if (origin !== this) this.queue.push(update)
    if (this.pending) this.stir()
    if (origin === this) return
    this.flushing ??= setTimeout(
      this.flush,
      restOf(this.flushedAt, EDIT_GAP_MS),
    )
    this.events.onChange()
  }

  private stir() {
    clearTimeout(this.calming)
    this.calming = setTimeout(() => {
      this.calming = undefined
      this.events.onChange()
    }, CALM_MS)
  }

  // Someone deleted a block while the text I wrote in it was still going to the room.
  private onTransaction = (transaction: Y.Transaction) => {
    if (transaction.origin !== this || !this.synced) return
    const lost = overwrittenBy(transaction, this.ledger, this.named)
    if (lost.spans.length) this.events.onOverwritten([lost])
  }

  // Only one cursor per tab: it changes field with the writer.
  private onCursor(field: string) {
    if (this.halted) return
    const hasCursor = this.awarenesses.get(field)?.cursor
    if (hasCursor) this.focus = field
    else if (this.focus !== field) return
    this.point()
  }

  private point() {
    this.pointing ??= setTimeout(() => {
      this.pointing = undefined
      const { focus, awarenesses, options } = this
      const cursor = awarenesses.get(focus ?? "")?.cursor ?? null
      if (this.synced && (!cursor || this.isShared(cursor)))
        options.room.presence.setKit({ cursor })
    }, CURSOR_MS)
  }

  private hideCursor() {
    clearTimeout(this.pointing)
    this.pointing = undefined
    // A document that opened too late never had a cursor: the one there belongs to the next.
    if (this.focus !== null) this.options.room.presence.setKit({ cursor: null })
  }

  // A cursor in content the room has not seen would show a clientID with no owner, which someone
  // else could take.
  private isShared(cursor: Cursor): boolean {
    const { ledger, provisional, inFlight } = this
    const known = [ledger.confirmed, provisional, ...inFlight.values()]
    return idsOf(cursor).every(({ client, clock }) =>
      known.some((clocks) => clock < clockOf(clocks, client)),
    )
  }
}
