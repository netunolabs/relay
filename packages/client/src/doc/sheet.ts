import { DOC, type DocFrame, type Level } from "@netunolabs/relay-contract"
import * as Y from "yjs"
import type { Room } from "../room.ts"
import type { ClosedReason } from "../status.ts"
import type { Ledger } from "./clocks.ts"
import { LocalCopy, type Opening } from "./copy.ts"
import { NOTHING_SAVED, type Saved } from "./disk.ts"
import { Fields } from "./fields.ts"
import { type DocEvents, DocProvider } from "./provider.ts"
import { leftoversIn, leftoversOf } from "./rescue.ts"
import type { Restarts } from "./restarts.ts"
import {
  type UnmergedReason,
  type UnmergedTexts,
  unmergedOf,
} from "./unmerged.ts"
import type { Excerpt, Reading } from "./unsent.ts"

const TRIES = 3

const page = globalThis as unknown as Partial<EventTarget>
// On a phone, a hidden tab can die without `pagehide`.
const LEAVING = ["pagehide", "visibilitychange"]

export interface SheetOptions {
  room: Room
  editor: number
  reading: Reading
  /** The fields with an open editor, and the block each one starts with. */
  fields: ReadonlyMap<string, string>
  unmerged: UnmergedTexts
  restarts: Restarts
  onChange(sheet: Sheet): void
  /** This document is unusable: set its content aside, if there is a reason, and open another. */
  onSpoiled(sheet: Sheet, why: UnmergedReason | null): void
  onDenied(sheet: Sheet, reason: ClosedReason): void
  onFieldRefused(field: string): void
}

/** An open document, with its copy. Starting over gives the doc a new sheet. */
export class Sheet implements DocEvents {
  readonly doc: Y.Doc
  readonly copy: LocalCopy
  readonly provider: DocProvider
  private readonly options: SheetOptions

  private constructor(doc: Y.Doc, copy: LocalCopy, options: SheetOptions) {
    this.doc = doc
    this.copy = copy
    this.options = options
    this.provider = new DocProvider(doc, {
      room: options.room,
      events: this,
      reading: options.reading,
      fields: options.fields,
      editor: options.editor,
      ledger: copy.ledger,
      gen: copy.gen,
      copy: copy.facts,
      dirty: copy.dirty,
      restarts: options.restarts,
    })
    copy.follow(this.provider)
    copy.onChange = () => this.onChange()
    for (const sign of LEAVING) page.addEventListener?.(sign, this.hurry)
  }

  static async open(options: SheetOptions, how: Opening): Promise<Sheet> {
    const { room, editor, unmerged } = options
    const { vault } = room.client
    const doc = new Fields()
    const name = vault.name(room.id, DOC)
    const copy = await LocalCopy.open(vault, name, doc, editor, how)
    const leftovers = leftoversOf(copy.salvaged)
    const isSafe = await unmerged.add([...copy.unmerged, ...leftovers])
    if ((leftovers.length || copy.isDamaged) && isSafe) await copy.settle()
    const sheet = new Sheet(doc, copy, options)
    void copy.recover(sheet.putAside)
    return sheet
  }

  /**
   * Sets aside what the room does not have, from the other tabs too, and deletes the copy. Says
   * whether it was deleted: a copy with the only content stays.
   */
  async leave(why: UnmergedReason): Promise<boolean> {
    const { copy } = this
    copy.freeze()
    let cleared = false
    for (let i = 0; i < TRIES && !cleared; i++) {
      const saved = await copy.read()
      const safe = await this.rescue(saved ?? NOTHING_SAVED, why)
      if (!saved || !safe) break
      // Another tab may have written meanwhile: what it brought also has to come out.
      cleared = await copy.clear(saved)
    }
    this.destroy()
    copy.release()
    return cleared
  }

  /**
   * The copy may have characters the room lost: it only stays if another tab still has something to
   * send. Says whether this browser still keeps the doc.
   */
  async renew(): Promise<boolean> {
    const { copy } = this
    await copy.save()
    copy.freeze()
    const saved = await copy.read()
    if (saved && !saved.unsent.size && !saved.unmerged.length)
      await copy.clear(saved)
    this.destroy()
    copy.release()
    return copy.works
  }

  async close() {
    this.provider.flush()
    this.provider.halt()
    // Only now is it known whether the last row reached the disk. If it did not, leaving would take
    // that content along.
    await this.copy.close()
    if (!this.copy.saves) await this.rescue(NOTHING_SAVED, "broken_copy")
    this.destroy()
  }

  /** The person signed out: nothing from here is kept. */
  abandon() {
    this.copy.abandon()
    this.destroy()
  }

  /**
   * The unmerged texts changed: the copy keeps the ones only it has, and the ones already in the
   * doc go away.
   */
  heed() {
    const { unmerged } = this.options
    this.copy.shelter(unmerged.loose)
    this.settle()
  }

  onChange() {
    this.options.onChange(this)
  }

  onConfirmed() {
    this.copy.confirm()
    this.settle()
  }

  onOpened({ gen, editor }: DocFrame, level: Level) {
    this.copy.learn(gen, { level, editor })
  }

  onLocked() {
    this.copy.lock()
  }

  onOverwritten(excerpts: Excerpt[]) {
    const unmerged = excerpts.map((e) => unmergedOf(e, "overwritten"))
    void this.options.unmerged.add(unmerged)
  }

  onFieldRefused(field: string) {
    this.options.onFieldRefused(field)
  }

  onSpoiled(why: UnmergedReason | null) {
    this.options.onSpoiled(this, why)
  }

  onDenied(reason: ClosedReason) {
    this.options.onDenied(this, reason)
  }

  private hurry = () => {
    this.provider.flush()
    this.provider.save()
    void this.copy.save()
  }

  // Before hearing everything from the room, nobody knows if someone already deleted what is here.
  private settle() {
    const { doc, copy, provider, options } = this
    if (provider.synced) options.unmerged.settle(doc, copy.ledger.confirmed)
  }

  private rescue(saved: Saved, why: UnmergedReason): Promise<boolean> {
    const { unmerged, reading } = this.options
    const { rows } = saved
    const all = [Y.encodeStateAsUpdate(this.doc), ...rows]
    const left = leftoversIn(all, rows, this.copy.ledger, reading, why)
    return unmerged.add([...saved.unmerged, ...left])
  }

  private putAside = async (saved: Saved, ledger: Ledger) => {
    const { unmerged, reading } = this.options
    const { rows } = saved
    const left = leftoversIn(rows, rows, ledger, reading, "broken_copy")
    const late = [...saved.unmerged, ...left]
    return late.length > 0 && unmerged.add(late)
  }

  private destroy() {
    for (const sign of LEAVING) page.removeEventListener?.(sign, this.hurry)
    this.provider.destroy()
    this.doc.destroy()
  }
}
