import {
  type ClosedReason,
  colorOf,
  devTicket,
  type RoomStatus,
  type SaveStatus,
} from "@netunolabs/relay-client"
import {
  PeopleStack,
  RelayProvider,
  RelayRoom,
  useMe,
  usePeople,
  useRelayClient,
  useRoomStatus,
  useSaveStatus,
} from "@netunolabs/relay-client/react"
import type { CSSProperties } from "react"
import { Chat } from "./chat.tsx"
import { Cursors } from "./cursors.tsx"
import { Avatar, nameOf } from "./people.tsx"
import { SharedText } from "./shared-text.tsx"

declare module "@netunolabs/relay-client" {
  // What each tab shares of itself. Declared once, it is typed in every hook.
  interface Register {
    presence: { cursor: { x: number; y: number } | null }
  }
}

// For development only: `relay start` gives a ticket to whoever asks, and each tab is a person. The
// README shows how to use the ones from your server.
const ticket = devTicket("http://127.0.0.1:8790")

/**
 * `RelayProvider` knows who is in this tab, from the ticket, and `RelayRoom` opens the room.
 * Everything inside it uses the same connection.
 */
export function App() {
  return (
    <RelayProvider ticket={ticket}>
      <RelayRoom id="example" initialPresence={{ cursor: null }}>
        <Page />
      </RelayRoom>
    </RelayProvider>
  )
}

function Page() {
  const me = useMe(({ id }) => id)
  return (
    <div className="room" style={{ "--me": colorOf(me) } as CSSProperties}>
      <Header />
      <Cursors>
        <SharedText />
        <Chat />
      </Cursors>
    </div>
  )
}

function Header() {
  return (
    <header>
      <div>
        <h1>Example room</h1>
        <Connection />
      </div>
      <Here />
    </header>
  )
}

/** Who is in the room, once per person, even with many tabs. */
function Here() {
  const people = usePeople()
  // The room says the name: it is null until this tab enters.
  const name = useMe((me) => me.name ?? nameOf(me.id))
  return (
    <div className="here">
      <p>
        You are <strong>{name}</strong>.
        {people.length === 1 && (
          <>
            {" "}
            <a href={location.href} target="_blank" rel="noopener">
              Open another tab
            </a>{" "}
            for company.
          </>
        )}
      </p>
      <PeopleStack
        people={people}
        label="In the room"
        className="stack"
        renderPerson={({ id, name }) => <Avatar id={id} name={name} />}
      />
    </div>
  )
}

/** The connection to the room, and whether what this person did is already saved there. */
function Connection() {
  const status = useRoomStatus()
  const save = useSaveStatus()
  const { retry } = useRelayClient()
  const { phase } = status
  return (
    <p className="connection" data-phase={phase}>
      <span role="status">{connectionOf(status)}</span>
      {phase !== "connecting" && save !== "saved" && <span>{SAVE[save]}</span>}
      {phase === "closed" && (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
    </p>
  )
}

const SAVE: Record<SaveStatus, string> = {
  saved: "All saved",
  saving: "Saving…",
  local: "What you did is kept in this browser",
  unsaved: "Something is only in this tab: do not close it",
}

function connectionOf(status: RoomStatus): string {
  switch (status.phase) {
    case "connecting":
      return "Entering the room…"
    case "live":
      return "Connected"
    case "offline":
      // Most drops end within seconds, and need no alarm.
      return status.isBrief
        ? "Reconnecting…"
        : "No connection. Trying to reconnect…"
    case "readonly":
      return "Connected, read-only"
    case "closed":
      return CLOSED[status.reason] ?? "This tab can no longer enter"
  }
}

const CLOSED: Partial<Record<ClosedReason, string>> = {
  not_found: "You have no access to this room",
  unauthenticated: "Your session ended. Sign in again",
  conflict: "Someone else signed in on this browser",
  outdated: "This page has a new version. Reload it",
}
