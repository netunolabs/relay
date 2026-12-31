import { type CommandProps, type Editor, Extension } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { ySyncPluginKey } from "@tiptap/y-tiptap"
import { writeGuard } from "../doc/guard.ts"
import type { Store } from "../store.ts"
import { EditorLink, type Target } from "./editor-link.ts"
import { keepPlace } from "./keep-place.ts"
import { shownPlugin } from "./let-in.ts"

const REWINDS = new Map<string, "undo" | "redo">([
  ["historyUndo", "undo"],
  ["historyRedo", "redo"],
])

interface RelayStorage {
  link: EditorLink | null
}

// `useEditor` rewrites `editable` with what the screen shows on every render: locked here once, the
// editor would never unlock.
function keepEditable(editor: Editor) {
  const setOptions = editor.setOptions.bind(editor)
  editor.setOptions = (options = {}) => {
    const { editable } = editor.options
    setOptions("extensions" in options ? { ...options, editable } : options)
  }
}

/**
 * A single extension, for any number of editors: each one has its own `EditorLink`. Part of it
 * comes from Tiptap's collaboration extension.
 */
export const relayExtension = (target: Store<Target>) =>
  Extension.create<unknown, RelayStorage>({
    name: "relay",
    priority: 1000,

    addStorage: () => ({ link: null }),

    onBeforeCreate() {
      const { editor, storage } = this
      const link = new EditorLink(editor, target)
      storage.link = link
      keepEditable(editor)
      editor.on("unmount", () => link.close())
    },

    // Only now: the editor is created while React renders, and opening the doc notifies other
    // components.
    onCreate() {
      const { extensions } = this.editor.extensionManager
      if (extensions.some(({ name }) => name === "undoRedo"))
        console.warn(
          "relay: use `StarterKit.configure({ undoRedo: false })`: this extension brings its own undo",
        )
      this.storage.link?.open()
    },

    addCommands() {
      const rewind = (how: "undo" | "redo") => () => {
        const { link } = this.storage
        return ({ tr, dispatch }: CommandProps) => {
          // The history makes its own transaction, and this one would be stale from the start.
          tr.setMeta("preventDispatch", true)
          return link?.rewind(how, !dispatch) ?? false
        }
      }
      return { undo: rewind("undo"), redo: rewind("redo") }
    },

    addKeyboardShortcuts() {
      // The key stops here: the browser's undo would change the doc outside the history.
      const press = (how: "undo" | "redo") => () => {
        this.editor.commands[how]()
        return true
      }
      return {
        "Mod-z": press("undo"),
        "Shift-Mod-z": press("redo"),
        "Mod-y": press("redo"),
      }
    },

    addProseMirrorPlugins() {
      const { editor, storage } = this
      const { link } = storage
      if (!link) return []
      const guard = writeGuard(link, ySyncPluginKey)
      return [
        shownPlugin(),
        new Plugin({
          key: new PluginKey("relay"),
          props: {
            editable: () => link.canWrite(),
            handleDOMEvents: {
              // Tiptap deletes what is dragged from its source without knowing if the target
              // accepted it.
              drop(_view, event) {
                if (editor.isEditable && !link.blocked) return false
                event.preventDefault()
                return true
              },
              // Undo from the browser menu, or from a gesture on a phone.
              beforeinput(_view, event) {
                const how = REWINDS.get(event.inputType)
                if (!how) return false
                event.preventDefault()
                link.rewind(how, false)
                return true
              },
            },
          },
          appendTransaction: (trs, before, after) =>
            keepPlace(trs, link.whole ?? before, after),
          filterTransaction(tr) {
            const passes = guard.filterTransaction(tr)
            if (passes && tr.getMeta("inputRule")) link.stopCapturing()
            return passes
          },
        }),
      ]
    },
  })
