import {
  PeopleStack,
  RelayProvider,
  RelayRoom,
  useConversation,
  usePeople,
  useRoomStatus,
} from "@netunolabs/relay-client/react"
import { useDocField } from "@netunolabs/relay-client/react/doc"
import { useDocExtension } from "@netunolabs/relay-client/tiptap"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import { createElement as h } from "react"
import { renderToString } from "react-dom/server"

function Here() {
  const people = usePeople()
  const { phase } = useRoomStatus()
  const { isLoading } = useConversation("chat")
  const { isReady } = useDocField("default")
  const label = `${phase} ${isLoading} ${isReady}`
  return h(PeopleStack, { people, label })
}

function Text() {
  const body = useDocExtension()
  const extensions = [StarterKit.configure({ undoRedo: false }), body]
  const editor = useEditor({ extensions, immediatelyRender: false })
  return h("main", null, h(EditorContent, { editor }))
}

const ticket = () => Promise.reject(new Error("there is no room on the server"))
const room = h(RelayRoom, {
  ...{ id: "room", editorVersion: 1 },
  children: [h(Here, { key: "here" }), h(Text, { key: "text" })],
})
const page = h(RelayProvider, { person: "user:ana", ticket, children: room })

process.stdout.write(renderToString(page))
