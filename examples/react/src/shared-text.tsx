import { useRoomStatus } from "@netunolabs/relay-client/react"
import {
  useDoc,
  useDocField,
  useUnmergedText,
} from "@netunolabs/relay-client/react/doc"
import { useDocExtension } from "@netunolabs/relay-client/tiptap"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"

/** The room doc has as many fields as the app wants, each one with a name and an editor. */
const FIELD = "default"

/**
 * The room doc, in Tiptap. The relay extension brings what other people write, their cursors and
 * each one's own undo, and locks a read-only person.
 */
export function SharedText() {
  const relay = useDocExtension(FIELD)
  const editor = useEditor({
    extensions: [
      // The extension brings its own undo: Tiptap's would also take what other people wrote.
      StarterKit.configure({ undoRedo: false }),
      relay,
    ],
    editorProps: { attributes: { "aria-label": "Room doc" } },
  })
  const { isReady } = useDocField(FIELD)
  const { status, blocked } = useDoc()
  const phase = useRoomStatus(({ phase }) => phase)
  // The doc can stop by itself, with the room open. If it was the room, the top of the page already
  // says so.
  const why =
    phase !== "closed" &&
    status.phase === "closed" &&
    (OVER[status.reason] ?? "The doc stopped in this tab. Reload the page.")

  return (
    <section className="text" aria-label="Doc" aria-busy={!isReady}>
      {why && <p className="notice">{why}</p>}
      {blocked && <p className="notice">{BLOCKED[blocked]}</p>}
      <Unmerged />
      {!why && <EditorContent editor={editor} />}
    </section>
  )
}

/**
 * What the person wrote that could not enter the doc. Without this on the screen, they lose it
 * without knowing.
 */
function Unmerged() {
  const { unmerged, discard } = useUnmergedText()
  return unmerged.map(({ id, text }) => (
    <div key={id} className="notice" role="alert">
      <p>This did not enter the doc. Copy what you still want:</p>
      <pre>{text}</pre>
      <button type="button" onClick={() => discard(id)}>
        Discard
      </button>
    </div>
  ))
}

const OVER: Record<string, string> = {
  disabled: "This relay is in none mode, which keeps no docs.",
  not_found: "This doc was deleted.",
}

const BLOCKED = {
  full: "The doc is full. Delete something to write again.",
  day: "This room reached its daily limit. You can only delete until tomorrow.",
}
