import { devTicket, type Room } from "@netunolabs/relay-client"
import type { DocView } from "@netunolabs/relay-client/doc"
import {
  RelayProvider,
  RelayRoom,
  usePresence,
  useRoom,
} from "@netunolabs/relay-client/react"
import { useDoc, useUnmergedText } from "@netunolabs/relay-client/react/doc"
import { useDocExtension } from "@netunolabs/relay-client/tiptap"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"

declare module "@netunolabs/relay-client" {
  interface Register {
    presence: { cursor: { x: number; y: number } | null }
    event: { type: "wave" }
  }
}

const ticket = devTicket("http://127.0.0.1:8790")

function Wave() {
  const room = useRoom()
  const xs: number[] = usePresence("cursor").map(({ value }) => value.x)
  // @ts-expect-error The event is the one that the app declared.
  const wrong = () => room.broadcast({ type: "wav" })
  const right = () =>
    room.share({ cursor: null }) && room.broadcast({ type: "wave" })
  return (
    <button type="button" onClick={right} onBlur={wrong}>
      {xs.length}
    </button>
  )
}

/** The internals exist at run time, and not in the types. */
// @ts-expect-error
const plumbing = (room: Room) => room.attach

function Text() {
  const title = useDocExtension("title", { seed: "heading" })
  const editor = useEditor({ extensions: [StarterKit, title] })
  const save = useDoc((view: DocView) => view.save)
  const { unmerged } = useUnmergedText()
  const undo = () => editor?.chain().focus().undo().run()
  return (
    <button type="button" onClick={undo} title={save}>
      {unmerged.length}
      <EditorContent editor={editor} />
      {String(plumbing(useRoom()))}
    </button>
  )
}

export const Page = () => (
  <RelayProvider ticket={ticket}>
    <RelayRoom id="room" initialPresence={{ cursor: null }}>
      <Wave />
      <Text />
    </RelayRoom>
  </RelayProvider>
)
