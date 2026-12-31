import { colorOf, devTicket, type SaveStatus } from "@netunolabs/relay-client"
import {
  PeopleStack,
  RelayProvider,
  RelayRoom,
  useConversation,
  useMe,
  usePeople,
  usePresence,
  useRelayClient,
  useRoom,
  useRoomEvent,
  useRoomIssue,
  useRoomStatus,
  useSaveStatus,
} from "@netunolabs/relay-client/react"
import { useUnmergedText } from "@netunolabs/relay-client/react/doc"
import { useDocExtension } from "@netunolabs/relay-client/tiptap"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import { type ReactNode, useState } from "react"

// A page with everything, as someone would write it: if the API changes shape, this stops
// compiling.
const ticket = devTicket("http://127.0.0.1:8790")

export function App({ loadTree }: { loadTree(): void }) {
  return (
    <RelayProvider ticket={ticket}>
      <RelayRoom
        id="wiki:acme:42"
        initialPresence={{ cursor: null }}
        editorVersion={1}
      >
        <Header loadTree={loadTree} />
        <Cursors>
          <Page />
          <Chat name="general" />
        </Cursors>
      </RelayRoom>
    </RelayProvider>
  )
}

function Header({ loadTree }: { loadTree(): void }) {
  const room = useRoom()
  const people = usePeople()
  const name = useMe((me) => me.name)
  const [toast, setToast] = useState("")

  useRoomEvent(
    (event, { from }) => {
      if (event.type === "wave") setToast(`${from?.name ?? "Someone"} waved`)
      else loadTree()
    },
    { onEnter: loadTree },
  )
  useRoomIssue((issue) => console.warn(issue.source, issue.code))

  return (
    <header>
      <PeopleStack people={people} label="In this room" />
      <span>{name ? `You are ${name}` : "Entering…"}</span>
      <button type="button" onClick={() => room.broadcast({ type: "wave" })}>
        Wave
      </button>
      <Connection />
      <output>{toast}</output>
    </header>
  )
}

const SAVE: Record<SaveStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  local: "Kept in this browser",
  unsaved: "Only in this tab: do not close it",
}

function Connection() {
  const status = useRoomStatus()
  const save = useSaveStatus()
  const { retry } = useRelayClient()
  if (status.phase === "closed")
    return (
      <button type="button" onClick={retry}>
        Try again
      </button>
    )
  if (status.phase === "offline" && !status.isBrief)
    return <p role="alert">No connection</p>
  return <p>{SAVE[save]}</p>
}

function Cursors({ children }: { children: ReactNode }) {
  const room = useRoom()
  const cursors = usePresence("cursor")
  return (
    <main
      onPointerMove={(e) => room.share({ cursor: { x: e.pageX, y: e.pageY } })}
      onPointerLeave={() => room.share({ cursor: null })}
    >
      {children}
      {cursors.map(({ id, person, value }) => (
        <i
          key={id}
          style={{
            position: "absolute",
            left: value.x,
            top: value.y,
            color: colorOf(person.id),
          }}
        >
          {person.name}
        </i>
      ))}
    </main>
  )
}

function Page() {
  const body = useDocExtension("body")
  const { unmerged, discard } = useUnmergedText("body")
  const editor = useEditor({
    extensions: [StarterKit.configure({ undoRedo: false }), body],
  })
  return (
    <article>
      {unmerged.map(({ id, text }) => (
        <aside key={id}>
          <p>This did not enter the page. Copy what you still want:</p>
          <pre>{text}</pre>
          <button type="button" onClick={() => discard(id)}>
            Discard
          </button>
        </aside>
      ))}
      <EditorContent editor={editor} />
    </article>
  )
}

function Chat({ name }: { name: string }) {
  const { messages, answering, outgoing, post, stop } = useConversation(name)
  const [text, setText] = useState("")
  return (
    <section>
      {messages.map(({ id, actor, parts }) => (
        <p key={id}>
          {actor}:{" "}
          {parts.map((part) => (part.type === "text" ? part.text : ""))}
        </p>
      ))}
      {answering.map(({ id, agent, parts }) => (
        <p key={id}>
          {agent}:{" "}
          {parts.map((part) => (part.type === "text" ? part.text : ""))}
          <button type="button" onClick={() => stop(id)}>
            Stop
          </button>
        </p>
      ))}
      {outgoing.map(({ id, state }) => (
        <p key={id}>{state}</p>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (post({ text, to: ["agent:echo"] })) setText("")
        }}
      >
        <input
          aria-label="Message"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </form>
    </section>
  )
}
