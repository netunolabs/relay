import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import { ySyncPluginKey } from "@tiptap/y-tiptap"

type Transaction = Parameters<typeof Plugin.prototype.getState>[0]["tr"]

const isFromRoom = (tr: Transaction): boolean =>
  tr.getMeta(ySyncPluginKey)?.isChangeOrigin === true

const opened = new WeakSet<Plugin>()

/**
 * A plugin's filter, like a character limit, applies to what is typed here. Refusing what the room
 * already has would make this screen differ from the doc.
 */
export function letIn(plugin: Plugin): Plugin {
  const { filterTransaction } = plugin.spec
  if (!filterTransaction || opened.has(plugin)) return plugin
  const spec = {
    ...plugin.spec,
    filterTransaction: (tr: Transaction, state: EditorState) =>
      isFromRoom(tr) || filterTransaction.call(plugin, tr, state),
  }
  // The same plugin, with the same key and state: only the filter changes.
  const open: Plugin = Object.create(plugin, { spec: { value: spec } })
  opened.add(open)
  return open
}

const shownKey = new PluginKey<number>("relay-shown")

const drawn = new WeakMap<EditorView, number>()

/** Counts how many times something from the room reached the editor. */
export const shownPlugin = () =>
  new Plugin<number>({
    key: shownKey,
    state: {
      init: () => 0,
      apply: (tr, count) => (isFromRoom(tr) ? count + 1 : count),
    },
    // It only runs after the editor draws: a plugin that fails while drawing stops before this.
    view(view) {
      const update = () => {
        drawn.set(view, shownIn(view.state))
      }
      update()
      return { update }
    },
  })

export const shownIn = (state: EditorState): number =>
  shownKey.getState(state) ?? 0

/** The same count, for what is on the screen. */
export const drawnIn = (view: EditorView): number => drawn.get(view) ?? 0
