import {
  PeopleStack,
  useAway,
  usePeople,
  useRelayClient,
  useRoom,
  useRoomEvent,
  useRoomIssue,
  useRoomStatus,
  useSaveStatus,
} from "@netunolabs/relay-client/react"
import { useEffect, useState } from "react"
import { Avatar } from "./avatar.tsx"
import { issueLabel, SAVE, statusLabel } from "./labels.ts"
import { visit } from "./visit.ts"

/** What passes and is not kept: the events someone sends, and what went wrong. */
function Notices() {
  const [heard, setHeard] = useState<string[]>([])
  const [issue, setIssue] = useState<string | null>(null)
  const isDown = useRoomStatus(
    (status) => status.phase === "offline" && !status.isBrief,
  )
  useRoomEvent((event, { from, isServer }) => {
    if (event.type !== "nudge") return
    const line = `${isServer ? "The API" : (from?.name ?? "Someone")} nudged`
    setHeard((all) => [...all, line].slice(-5))
  })
  useRoomIssue((it) => setIssue((last) => issueLabel(it) ?? last))
  useEffect(() => {
    if (!issue) return
    const timer = setTimeout(() => setIssue(null), 10_000)
    return () => clearTimeout(timer)
  }, [issue])
  return (
    <>
      <p role="status" aria-label="Notice">
        {heard.join(", ")}
      </p>
      {isDown && (
        <p className="notice">
          The connection dropped. What you write is still kept here.
        </p>
      )}
      {issue && (
        <p className="notice" role="alert">
          {issue}
        </p>
      )}
    </>
  )
}

/** Who is on this page, and how the connection to its room is doing. */
export function Lobby({ title }: { title: string }) {
  const room = useRoom()
  const status = useRoomStatus()
  const save = useSaveStatus()
  const people = usePeople()
  const tabs = people.flatMap(({ connections }) => connections).length
  const client = useRelayClient()
  const isAway = useAway()

  useEffect(() => {
    room.share({ isAway })
  }, [isAway, room])

  useEffect(() => {
    if (save !== "unsaved") return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    addEventListener("beforeunload", warn)
    return () => removeEventListener("beforeunload", warn)
  }, [save])

  return (
    <header>
      <div>
        <h1>{title}</h1>
        <p>
          You are <strong>{visit.name}</strong>.{" "}
          <span role="status" aria-label="Connection">
            {statusLabel(status)}
          </span>
          {" · "}
          <span role="status" aria-label="Save status">
            {SAVE[save]}
          </span>
        </p>
        <p className="hint">
          Open this URL in another tab, with another <code>?name=</code>. You
          can also use <code>&amp;level=read</code>,{" "}
          <code>&amp;page=other</code>, <code>&amp;space=other</code> and{" "}
          <code>&amp;editor=1</code>, an old editor.
        </p>
        <Notices />
      </div>
      <div>
        <PeopleStack
          people={people}
          label="In the room"
          className="stack"
          renderPerson={(person) => <Avatar person={person} />}
        />
        <p className="hint">
          {tabs < 2 ? "Only this tab" : `This tab and ${tabs - 1} more`}
        </p>
        <p>
          <button
            type="button"
            onClick={() => room.broadcast({ type: "nudge" })}
          >
            Nudge the room
          </button>{" "}
          <button type="button" onClick={() => void client.signOut()}>
            Sign out
          </button>
        </p>
      </div>
    </header>
  )
}
