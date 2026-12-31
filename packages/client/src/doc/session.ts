import { type Blocked, DOC } from "@netunolabs/relay-contract"
import type * as Y from "yjs"
import { keep } from "../presence.ts"
import type { Room } from "../room.ts"
import {
  type ClosedReason,
  isFinal,
  type RoomStatus,
  type SaveStatus,
} from "../status.ts"
import { type Handle, type Openable, State } from "../store.ts"
import type { Opening } from "./copy.ts"
import type { Writer } from "./guard.ts"
import type { DocProvider } from "./provider.ts"
import { Restarts } from "./restarts.ts"
import { Sheet, type SheetOptions } from "./sheet.ts"
import {
  type UnmergedReason,
  type UnmergedText,
  UnmergedTexts,
} from "./unmerged.ts"

export interface DocOptions {
  /** The editor's version. Raise it when the editor learns a new block or attribute. */
  editorVersion: number
  /** The blocks worth keeping as unmerged text even when empty, like an image. */
  atoms: readonly string[]
}

export interface DocView {
  /** The room's and, after entering it, the doc's. */
  status: RoomStatus
  /** Changes when the document is another one. */
  key: string
  doc: Y.Doc | null
  provider: DocProvider | null
  /** What is left to save of the doc, with the unmerged text. */
  save: SaveStatus
  /** Only what makes the doc smaller gets in: it is full, or the room reached its daily limit. */
  blocked: Blocked | null
  /** False: what is written offline is lost when the tab closes. */
  hasCopy: boolean
  /** What the person wrote that did not enter the doc. */
  unmerged: readonly UnmergedText[]
  /** The fields the screen shows, with an open editor in them or not. */
  fields: ReadonlyMap<string, FieldView>
}

export interface FieldView {
  /** There is something to show, or the room said there is nothing. */
  isReady: boolean
  isEditable: boolean
  /** The field did not fit in the doc: there are too many fields already. */
  isRefused: boolean
}

const CONNECTING: RoomStatus = { phase: "connecting" }

const CLOSED: DocView = {
  status: CONNECTING,
  key: "",
  doc: null,
  provider: null,
  save: "saved",
  blocked: null,
  hasCopy: true,
  unmerged: [],
  fields: new Map(),
}

const alike = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b)

// Not being in a copy is only a loss while the room does not have it either.
function docSave({ provider, copy }: Sheet): SaveStatus {
  if (!provider.pending) return provider.isCalm ? "saved" : "saving"
  if (provider.online) return "saving"
  if (!copy.saves) return "unsaved"
  return copy.busy ? "saving" : "local"
}

// An unmerged text is safe in its own database or in the copy. Outside both, it is only in this
// tab.
function saveOf(
  sheet: Sheet | null,
  unmerged: UnmergedTexts | null,
): SaveStatus {
  const doc = sheet ? docSave(sheet) : "saved"
  const loose = unmerged?.loose ?? []
  if (doc === "unsaved" || !loose.length || sheet?.copy.shelters(loose))
    return doc
  return unmerged?.failed && !sheet?.copy.busy ? "unsaved" : "saving"
}

/**
 * A room's doc, with every field. Whatever blocks it ends the same way: what is missing becomes
 * unmerged text, and another document gets everything.
 */
export class DocSession implements Openable<DocView>, Writer {
  private readonly room: Room
  private readonly options: DocOptions
  private readonly state = new State<DocView>(CLOSED)
  /** The fields with an open editor: which block they start with, and how many use them. */
  private readonly seeds = new Map<string, string>()
  private readonly editors = new Map<string, number>()
  /** The ones the screen shows, with an editor in them or not, and in how many places. */
  private readonly watched = new Map<string, number>()
  /**
   * The fields that did not fit and were already reported: the refusal repeats each time the
   * network comes back.
   */
  private readonly told = new Set<string>()
  private unmerged: UnmergedTexts | null = null
  private sheet: Sheet | null = null
  /** Each opening has its own: what belonged to another arrives late. */
  private visit = 0
  private restarts = new Restarts()
  /** Why it stopped for good. */
  private stopped: ClosedReason | null = null
  /** The text becoming unmerged text: closing waits for it. */
  private leaving: Promise<unknown> = Promise.resolve()
  private release: (() => void) | null = null
  private unwatch: (() => void) | null = null

  /** @internal */
  constructor(room: Room, options: DocOptions) {
    this.room = room
    this.options = options
  }

  get = (): DocView => this.state.get()

  subscribe = (listener: () => void) => this.state.subscribe(listener)

  /** @internal */
  get isStopped(): boolean {
    return this.stopped !== null
  }

  /** @internal */
  get save(): SaveStatus {
    return this.state.get().save
  }

  /** @internal */
  open() {
    const { room } = this
    this.restarts = new Restarts()
    this.stopped = null
    this.told.clear()
    const visit = ++this.visit
    // The doc holds the room open, even with no other component in it.
    this.release = room.client.hold(room.id)
    this.unwatch = room.subscribe(this.follow)
    // The two databases open together: a slow browser delays the doc only once.
    const unmerged = new UnmergedTexts(room.client.vault, room.id, {
      onChange: this.heed,
      onNew: ({ field, why }) =>
        room.onIssue.tell({ source: "unmerged", field, code: why }),
    })
    this.unmerged = unmerged
    this.watch(this.unfold(visit, unmerged, "whole"))
  }

  /** @internal */
  close() {
    this.visit++
    const { sheet, unmerged, leaving } = this
    this.sheet = null
    this.unmerged = null
    this.stopped = null
    this.unwatch?.()
    this.show(CLOSED)
    this.room.refresh()
    // The last edit and the goodbye go through this connection: it only closes after them.
    sheet?.provider.flush()
    sheet?.provider.halt()
    this.release?.()
    this.release = this.unwatch = null
    void (async () => {
      await leaving.catch(() => {})
      await sheet?.close()
      unmerged?.close(sheet?.copy.held ?? new Set())
    })()
  }

  canWrite(): boolean {
    return this.sheet?.provider.canWrite() ?? false
  }

  get blocked(): Blocked | null {
    return this.sheet?.provider.blocked ?? null
  }

  /**
   * An editor opened this field. If empty, it starts with the `seed` block, a single one for
   * everyone.
   */
  openField(field: string, seed = "paragraph"): () => void {
    this.seeds.set(field, seed)
    this.editors.set(field, (this.editors.get(field) ?? 0) + 1)
    this.sheet?.provider.plant()
    this.refresh()
    let gone = false
    return () => {
      if (gone) return
      gone = true
      const left = (this.editors.get(field) ?? 1) - 1
      if (left) this.editors.set(field, left)
      else {
        this.editors.delete(field)
        this.seeds.delete(field)
      }
      this.refresh()
    }
  }

  /**
   * Someone shows this field without opening an editor in it, and wants to know when it changes.
   */
  watchField(field: string): () => void {
    this.watched.set(field, (this.watched.get(field) ?? 0) + 1)
    this.refresh()
    let gone = false
    return () => {
      if (gone) return
      gone = true
      const left = (this.watched.get(field) ?? 1) - 1
      if (left) this.watched.set(field, left)
      else this.watched.delete(field)
      this.refresh()
    }
  }

  /** What can be done in this field now, with an open editor in it or not. */
  viewOf(field: string): FieldView {
    const { sheet } = this
    if (!sheet) return { isReady: false, isEditable: false, isRefused: false }
    const { provider } = sheet
    const lock = provider.lockOf(field)
    return {
      isReady: provider.shows(field),
      isEditable: lock === null,
      isRefused: lock === "refused",
    }
  }

  /** The person already used this unmerged text, or does not want it any more. */
  discard = async (id: string): Promise<void> => {
    await this.unmerged?.drop([id])
  }

  // A failure nobody waits for would leave the doc opening forever.
  private watch(work: Promise<unknown>) {
    const { visit } = this
    work.catch((e: unknown) => {
      console.error("relay: the doc stopped", e)
      if (visit === this.visit) this.end("stuck")
    })
  }

  private async unfold(visit: number, unmerged: UnmergedTexts, how: Opening) {
    const { room, restarts, seeds } = this
    const { editorVersion, atoms } = this.options
    const options: SheetOptions = {
      room,
      editor: editorVersion,
      reading: { atoms: new Set(atoms) },
      fields: seeds,
      unmerged,
      restarts,
      onChange: (sheet) => sheet === this.sheet && this.refresh(),
      onSpoiled: (sheet, why) => this.watch(this.startOver(sheet, why)),
      onDenied: (sheet, reason) => this.watch(this.deny(sheet, reason)),
      onFieldRefused: (field) => {
        if (this.told.has(field)) return
        this.told.add(field)
        room.onIssue.tell({ source: "field", field, code: "limited" })
      },
    }
    // A copy that does not even open must not keep anyone out of the doc.
    const sheet = await Sheet.open(options, how).catch((e: unknown) => {
      console.error("relay: this browser's copy did not open", e)
      return Sheet.open(options, "none")
    })
    if (visit !== this.visit) return sheet.close()
    this.sheet = sheet
    this.heed()
    sheet.provider.connect()
  }

  // The lock is immediate, in the provider. What comes after waits for the disk.
  private async startOver(sheet: Sheet, why: UnmergedReason | null) {
    const { visit, unmerged } = this
    if (sheet !== this.sheet || !unmerged) return
    const hasCopy = await this.leave(sheet, why)
    if (visit !== this.visit) return
    this.sheet = null
    if (this.restarts.isStuck) return this.end("stuck")
    this.refresh()
    await this.unfold(visit, unmerged, hasCopy ? "blank" : "none")
  }

  private leave(sheet: Sheet, why: UnmergedReason | null): Promise<boolean> {
    const leaving = why ? sheet.leave(why) : sheet.renew()
    this.leaving = leaving
    // Only now: a listener may close the doc, and closing waits for the unmerged text.
    this.refresh()
    return leaving
  }

  // Someone turned away who may come back finds the doc as they left it.
  private async deny(sheet: Sheet, reason: ClosedReason) {
    if (sheet !== this.sheet) return
    if (reason === "signed_out") return this.expel()
    if (!isFinal(reason)) {
      sheet.copy.lock()
      this.end(reason)
      return sheet.copy.close()
    }
    const { visit } = this
    await this.leave(sheet, "access")
    if (visit !== this.visit) return
    this.sheet = null
    this.end(reason)
  }

  // A doc that had stopped, or is still opening, does not hear this from the provider.
  private follow = () => {
    const { status } = this.room
    const isOut = status.phase === "closed" && status.reason === "signed_out"
    if (isOut && this.stopped !== "signed_out") this.expel()
    else this.refresh()
  }

  /** The person signed out: nothing they saw stays, not even what is still opening. */
  private expel() {
    this.visit++
    const { sheet, unmerged } = this
    this.sheet = this.unmerged = null
    this.stopped = "signed_out"
    sheet?.abandon()
    unmerged?.abandon()
    this.refresh()
  }

  private end(reason: ClosedReason) {
    this.stopped = reason
    this.refresh()
  }

  private heed = () => {
    this.sheet?.heed()
    this.refresh()
  }

  private refresh = () => {
    this.show(this.view())
  }

  private show(view: DocView) {
    const before = this.state.get()
    this.state.set(view)
    if (before.save !== view.save) this.room.refresh()
  }

  private status(): RoomStatus {
    if (this.stopped) return { phase: "closed", reason: this.stopped }
    const { status } = this.room
    // When the room stops, the doc only says the same after putting away what was left to send.
    const isOwn =
      status.phase === "closed"
        ? status.reason !== "outdated"
        : status.phase === "live" || status.phase === "readonly"
    return isOwn ? (this.sheet?.provider.status ?? CONNECTING) : status
  }

  private view(): DocView {
    const { sheet, unmerged, seeds, watched } = this
    const before = this.state.get()
    const status = this.status()
    const names = new Set([...seeds.keys(), ...watched.keys()])
    const views = [...names].map((f) => [f, this.viewOf(f)] as const)
    const isSame = alike([...before.fields], views)
    return {
      status: alike(before.status, status) ? before.status : status,
      key: sheet?.doc.guid ?? "",
      doc: sheet?.doc ?? null,
      provider: sheet?.provider ?? null,
      save: saveOf(sheet, unmerged),
      blocked: this.blocked,
      hasCopy: sheet?.copy.works ?? before.hasCopy,
      unmerged: keep(before.unmerged, unmerged?.list ?? CLOSED.unmerged),
      fields: isSame ? before.fields : new Map(views),
    }
  }
}

/** This room's doc, one per tab. */
export const docIn = (room: Room, options: DocOptions): Handle<DocSession> =>
  room.handleOf(DOC, () => new DocSession(room, options))
