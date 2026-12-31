import { type Blocked, isPerson } from "@netunolabs/relay-contract"
import type { Editor } from "@tiptap/core"
import { type EditorState, type Plugin, Selection } from "@tiptap/pm/state"
import {
  type ProsemirrorBinding,
  redo,
  undo,
  yCursorPlugin,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
  yUndoPluginKey,
} from "@tiptap/y-tiptap"
import type * as Y from "yjs"
import type { DocAwareness } from "../doc/awareness.ts"
import type { Writer } from "../doc/guard.ts"
import type { DocSession } from "../doc/session.ts"
import type { Room } from "../room.ts"
import type { ClosedReason } from "../status.ts"
import type { Handle, Store } from "../store.ts"
import { caretOf } from "./carets.ts"
import { fillBlocks } from "./fill.ts"
import { heal } from "./heal.ts"
import { tend } from "./history.ts"
import { drawnIn, letIn, shownIn } from "./let-in.ts"

/** Where an editor writes. It changes when the screen changes room or field. */
export interface Target {
  room: Room
  session: Handle<DocSession>
  field: string
  /** The block the field starts with. */
  seed: string
  color: string
}

/** What ties the editor to a single document: another document, other plugins. */
interface Bond {
  doc: Y.Doc
  plugins: readonly Plugin[]
  history: Y.UndoManager
  awareness: DocAwareness
  /** Releases the history, which does not end by itself, and the document's listeners. */
  end(): void
}

/** The doc an app plugin did not let show. */
interface Stall {
  doc: Y.Doc
  error: Error
  end(): void
}

// Two trips through the room, up to 500 ms each: the tab next in line to fix it may be the last to
// see the break, and its fix still has to come back.
const TURN_MS = 1_200
const LONG_TURNS = 4
/**
 * After the first ones the wait gets shorter: in a full room, the editor of the last person would
 * stay locked.
 */
const SHORT_TURN_MS = 200
const turnAt = (place: number) =>
  Math.min(place, LONG_TURNS) * TURN_MS +
  Math.max(place - LONG_TURNS, 0) * SHORT_TURN_MS
/** The least that someone who cannot fix the doc waits for the others before reporting it. */
const OTHERS_MS = 2_000

/**
 * With these the doc leaves the screen: it stopped belonging to the reader, or does not exist here.
 */
const LEFT = new Set<ClosedReason>(["signed_out", "not_found", "disabled"])

const isSamePlace = (a: Target, b: Target) =>
  a.session === b.session && a.field === b.field && a.seed === b.seed

const touches = ({ changedParentTypes }: Y.Transaction, field: Y.XmlFragment) =>
  (changedParentTypes as ReadonlyMap<unknown, unknown>).has(field)

/**
 * Where the cursor is, without the screen positions: by the time it comes back, they will have
 * changed.
 */
function placeIn({ beforeTransactionSelection: place }: ProsemirrorBinding) {
  return place && { ...place, absAnchor: -1, absHead: -1 }
}

/** Whether this editor wrote it. Another editor of the same field uses the same origin. */
function isOwn({ mux }: ProsemirrorBinding, { origin }: Y.Transaction) {
  let isFree = false
  mux(() => {
    isFree = true
  })
  return origin === ySyncPluginKey && !isFree
}

/** An editor and the field it writes in. React's strict mode creates two. */
export class EditorLink implements Writer {
  private readonly editor: Editor
  private readonly target: Store<Target>
  private at: Target | null = null
  private bond: Bond | null = null
  private stall: Stall | null = null
  private unaim: (() => void) | null = null
  private leave: (() => void) | null = null
  /** What the editor already knows about the lock. */
  private isOpen = false
  private hadFocus = false
  /** The field has not opened for writing yet: this is when the editor's `autofocus` counts. */
  private isNew = true
  /** What was on the screen before a change from the room, or before a block broke. */
  whole: EditorState | null = null
  /** The doc that cannot be shown was already reported. */
  private hasTold = false
  private mending: ReturnType<typeof setTimeout> | undefined

  constructor(editor: Editor, target: Store<Target>) {
    this.editor = editor
    this.target = target
  }

  /** False also between one document and the next: what got into the editor would be lost. */
  canWrite(): boolean {
    const { at, bond } = this
    return !!at && !!bond && at.session.it.viewOf(at.field).isEditable
  }

  get blocked(): Blocked | null {
    return this.at?.session.it.blocked ?? null
  }

  /** Why the doc is not shown whole. A field that is still empty does not count. */
  private get flaw(): Error | null {
    if (this.stall) return this.stall.error
    const sync = this.bond && ySyncPluginKey.getState(this.editor.state)
    return sync?.type.length ? sync.binding.invalidContentError : null
  }

  open() {
    if (this.unaim) return
    this.unaim = this.target.subscribe(this.aim)
    this.aim()
  }

  /** After the editor leaves the screen. */
  close() {
    this.unaim?.()
    this.unaim = null
    this.part()
  }

  /** False, leaving the history alone, if writing is not possible or there is nothing to do. */
  rewind(how: "undo" | "redo", isTrial: boolean): boolean {
    const { editor, bond } = this
    // `isEditable` also counts a block the editor does not know, and the app's own lock.
    if (!bond || !editor.isEditable || !this.canWrite() || this.blocked)
      return false
    const { undoStack, redoStack } = bond.history
    if (!(how === "undo" ? undoStack : redoStack).length) return false
    if (isTrial) return true
    const isDone = (how === "undo" ? undo : redo)(editor.state) === true
    // Now, without waiting for this tab's place: the undo and its fix reach the others together.
    this.mend()
    return isDone
  }

  /** What comes now is undone apart from what came before. */
  stopCapturing() {
    this.bond?.history.stopCapturing()
  }

  private aim = () => {
    const next = this.target.get()
    const { at } = this
    if (at && isSamePlace(at, next)) {
      this.at = next
      return this.paint()
    }
    if (at) {
      this.part()
      this.clear()
    }
    this.at = next
    const { session, field, seed } = next
    const unwatch = session.subscribe(this.follow)
    const shut = session.it.openField(field, seed)
    this.leave = () => {
      unwatch()
      shut()
    }
    this.follow()
  }

  private part() {
    this.leave?.()
    this.leave = null
    this.at = null
    this.rest()
    this.unstall()
    this.unbind()
    this.isOpen = this.hadFocus = this.hasTold = false
  }

  private follow = () => {
    const { at } = this
    if (!at) return
    const { it } = at.session
    const { doc, status } = it.get()
    if (this.stall?.doc !== doc) this.unstall()
    if (this.bond && this.bond.doc !== doc) this.unbind()
    // Until the new doc arrives, the previous one stays on the screen, locked. Whoever lost the
    // room, or signed out, does not keep reading.
    if (!doc && status.phase === "closed" && LEFT.has(status.reason))
      this.clear()
    const isDue = !this.bond && !this.stall
    if (isDue && it.viewOf(at.field).isReady) this.bind(at)
    this.check()
  }

  // The old ones leave first, in `unbind`: in a single step, their state would pass to the new
  // ones.
  private bind({ session, field }: Target) {
    const { doc, provider } = session.get()
    if (!doc || !provider) return
    const { editor } = this
    const fragment = doc.getXmlFragment(field)
    const awareness = provider.awareness(field)
    const sync = {
      // Without it, an unknown block would be deleted from everyone's doc.
      onInvalidContent: () => {},
      // With it, `show` does the drawing: a failure in there would leave listeners on the document.
      mapping: new Map(),
    }
    const plugins = [
      ySyncPlugin(fragment, sync),
      yUndoPlugin(),
      yCursorPlugin(awareness, { cursorBuilder: caretOf }),
    ]
    const before = editor.state
    const state = before.reconfigure({
      plugins: [...before.plugins.map(letIn), ...plugins],
    })
    const undoing = yUndoPluginKey.getState(state)
    if (!undoing) return
    const { undoManager: history, destroyListeners } = undoing
    const error = this.show(state)
    if (error) {
      history.destroy()
      // Only the y-tiptap view would remove them, and it may never have been created.
      for (const one of destroyListeners) doc.off("destroy", one)
      this.wait(doc, fragment, error)
      this.draw(before)
      return
    }
    const ends = [
      tend(history),
      fillBlocks(fragment, editor.schema),
      this.watch(fragment),
    ]
    const end = () => {
      for (const one of ends) one()
    }
    this.settle()
    this.bond = { doc, plugins, history, awareness, end }
    this.paint()
  }

  /** False if an app plugin failed while drawing. */
  private draw(state: EditorState): boolean {
    const { view } = this.editor
    try {
      view.updateState(state)
      return true
    } catch {
      // ProseMirror has stopped reading what is typed, but the browser would still show it.
      view.dom.setAttribute("contenteditable", "false")
      return false
    }
  }

  /** The error, if an app plugin failed and the doc did not reach the screen. */
  private show(state: EditorState): Error | null {
    const { view } = this.editor
    const binding = ySyncPluginKey.getState(state)?.binding
    let error = new Error("the room doc was not shown")
    try {
      view.updateState(state)
      binding?._forceRerender()
      if (drawnIn(view) !== shownIn(state)) return null
    } catch (e) {
      error = e instanceof Error ? e : new Error(String(e))
    }
    console.error("relay: an editor plugin failed with the room doc", error)
    binding?.destroy()
    return error
  }

  // The editor stays locked, and only a change in this field is worth another try: each one
  // rebuilds the whole field.
  private wait(doc: Y.Doc, fragment: Y.XmlFragment, error: Error) {
    const retry = (change: Y.Transaction) => {
      if (!touches(change, fragment)) return
      this.unstall()
      queueMicrotask(this.follow)
    }
    doc.on("afterTransaction", retry)
    const end = () => doc.off("afterTransaction", retry)
    this.stall = { doc, error, end }
  }

  private unstall() {
    this.stall?.end()
    this.stall = null
  }

  // If the editor did not show what came from outside, the next key would delete it for everyone.
  // It draws everything again or, if it cannot, stays locked.
  private watch(fragment: Y.XmlFragment): () => void {
    const { doc } = fragment
    const { view } = this.editor
    const binding = ySyncPluginKey.getState(view.state)?.binding
    if (!doc || !binding) return () => {}
    // Per change, not only the last one: one can start before the previous one ends.
    const states = new WeakMap<Y.Transaction, EditorState>()
    let place = binding.beforeTransactionSelection
    const look = (change: Y.Transaction) => {
      states.set(change, view.state)
      // Later is too late: once the editor locks, the browser takes its focus at once.
      if (this.isOpen) this.hadFocus = view.hasFocus()
      // The broken block leaves the screen with the cursor, which y-tiptap only keeps when the doc
      // is whole.
      if (binding.invalidContentError) {
        binding.beforeTransactionSelection ??= place
        return
      }
      place = placeIn(binding)
      this.whole = view.state
    }
    const check = (change: Y.Transaction) => {
      if (!touches(change, fragment) || isOwn(binding, change)) return
      const state = states.get(change)
      if (this.bond?.doc !== doc || !state) return
      if (drawnIn(view) !== shownIn(state)) return this.check()
      // Without the doc plugins ProseMirror locks itself, and only `relock` opens it again.
      this.isOpen = false
      this.unbind(state)
      this.follow()
    }
    doc.on("beforeTransaction", look)
    doc.on("afterTransaction", check)
    return () => {
      doc.off("beforeTransaction", look)
      doc.off("afterTransaction", check)
    }
  }

  private check() {
    this.relock()
    if (!this.flaw) {
      this.hasTold = false
      return this.rest()
    }
    const wait = this.waitMs()
    // Outside the current transaction: the fix only reaches the editor when it ends.
    if (!wait) return queueMicrotask(this.mend)
    this.mending ??= setTimeout(this.mend, wait)
  }

  private rest() {
    clearTimeout(this.mending)
    this.mending = undefined
  }

  /**
   * This tab's place in the queue of writers, which every tab sees the same: two at once would add
   * the same line twice. An agent has no editor.
   */
  private waitMs(): number {
    const { at } = this
    if (!at) return OTHERS_MS
    const { peers, me } = at.room.presence
    const queue = [...peers].flatMap(([id, { present }]) => {
      const { person, connection } = present
      return connection.level === "write" && isPerson(person.id) ? [id] : []
    })
    const last = turnAt(Math.max(queue.length - 1, 0))
    // One long wait after the last place, which may be the only one with this field open.
    if (!this.canWrite()) return Math.max(OTHERS_MS, last + TURN_MS)
    return turnAt(Math.max(queue.sort().indexOf(me ?? ""), 0))
  }

  /** Fixes what it can. The rest, only another version of the editor knows. */
  private mend = () => {
    this.rest()
    const { at, bond, flaw: detail, editor } = this
    if (!at || !detail) return
    const fragment = this.canWrite() && bond?.doc.getXmlFragment(at.field)
    if (fragment && heal(fragment, editor.schema, !this.blocked))
      return queueMicrotask(() => this.check())
    if (this.hasTold) return
    this.hasTold = true
    const { room, field } = at
    room.onIssue.tell({
      ...{ source: "field", field, code: "invalid_content", detail },
    })
  }

  // y-tiptap only keeps the position number, which may fall between two blocks of the new doc:
  // typing there would open another paragraph.
  private settle() {
    const { view } = this.editor
    const { selection, tr } = view.state
    const { $anchor, $head } = selection
    if ($anchor.parent.inlineContent && $head.parent.inlineContent) return
    view.dispatch(tr.setSelection(Selection.near($head, -1)))
  }

  /** `state` is what stays on the screen: the last one it could draw. */
  private unbind(state = this.editor.state) {
    const { editor, bond } = this
    if (!bond) return
    this.bond = this.whole = null
    if (!editor.isDestroyed) {
      const plugins = state.plugins.filter(
        (plugin) => !bond.plugins.includes(plugin),
      )
      const isDrawn = this.draw(state.reconfigure({ plugins }))
      if (!isDrawn) ySyncPluginKey.getState(state)?.binding.destroy()
    }
    bond.end()
  }

  private paint() {
    const { at, bond } = this
    if (at) bond?.awareness.setLocalStateField("user", { color: at.color })
  }

  // ProseMirror only reads `editable` again when the state changes.
  private relock() {
    const { view } = this.editor
    const isOpen = this.canWrite() && !this.flaw
    if (isOpen === this.isOpen) return
    this.isOpen = isOpen
    if (!isOpen && !this.flaw) this.hadFocus = view.hasFocus()
    // Showing the state writes to the doc, and once open that already rewrites `hadFocus`.
    const { hadFocus } = this
    view.dispatch(view.state.tr)
    if (isOpen) this.refocus(hadFocus)
  }

  // A locked editor has no focus: it comes back, or comes through `autofocus`, if nobody took it.
  private refocus(hadFocus: boolean) {
    const { isNew, editor } = this
    this.hadFocus = this.isNew = false
    const { view, options } = editor
    const { activeElement, body } = view.dom.ownerDocument
    const isTaken = activeElement && activeElement !== body && !view.hasFocus()
    if (isTaken) return
    if (hadFocus) view.focus()
    else if (isNew && (options.autofocus ?? false) !== false) {
      editor.commands.focus(options.autofocus)
    }
  }

  // The doc from another place cannot stay on the screen until this one arrives.
  private clear() {
    const { view, state } = this.editor
    const { tr, doc, schema } = state
    const blank = schema.topNodeType.createAndFill()
    if (!blank || doc.eq(blank)) return
    tr.replaceWith(0, doc.content.size, blank.content)
    // As a change from the room: the filter of an app plugin must not refuse it.
    view.dispatch(tr.setMeta(ySyncPluginKey, { isChangeOrigin: true }))
  }
}
