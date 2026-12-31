import type { Message, OutgoingPost } from "@netunolabs/relay-client"
import {
  type OpenConversation,
  useConversation,
  useMe,
  useRoomStatus,
} from "@netunolabs/relay-client/react"
import {
  type KeyboardEvent,
  type ReactNode,
  type SubmitEvent,
  useState,
} from "react"
import { Avatar, nameOf } from "./people.tsx"

/** A room has many conversations, each one with a name. */
const CONVERSATION = "general"
/** The example agent of `relay start` answers to any `agent:<name>`. */
const AGENT = "agent:Echo"

/** A conversation between the people in the room and an agent. */
export function Chat() {
  const conversation = useConversation(CONVERSATION)
  const { messages, answering, outgoing, typing, isLoading, error } =
    conversation
  const phase = useRoomStatus(({ phase }) => phase)
  const isEmpty = !messages.length && !outgoing.length
  const isOver = error === "disabled" || error === "not_found"
  const canWrite = !isOver && phase !== "readonly" && phase !== "closed"

  return (
    <section className="chat" aria-label="Conversation">
      <div className="log" role="log">
        <ol>
          {isLoading && phase !== "closed" && (
            <li className="hint">
              {phase === "offline"
                ? "The messages show up when the connection is back."
                : "Opening the conversation…"}
            </li>
          )}
          {conversation.hasOlder && (
            <li className="hint">There are older messages.</li>
          )}
          {messages.map((message) => (
            <Said
              key={message.id}
              message={message}
              conversation={conversation}
            />
          ))}
          {answering.map(({ id, agent, parts }) => (
            <Entry
              key={id}
              from={agent}
              parts={parts}
              isLive={phase !== "offline"}
            >
              <Ask onClick={() => conversation.stop(id)}>Stop</Ask>
            </Entry>
          ))}
          {outgoing.map((post) => (
            <Outgoing key={post.id} post={post} conversation={conversation} />
          ))}
          {isEmpty && !isLoading && !error && (
            <li className="hint">
              Nobody has said anything yet. Echo is the example agent of the
              relay: it repeats what it hears.
            </li>
          )}
          {error && <li className="notice">{ERRORS[error] ?? RETRYING}</li>}
        </ol>
      </div>
      <p className="typing" aria-live="polite">
        {typing.length > 0 &&
          `${typing.map(({ name }) => name).join(", ")} typing…`}
      </p>
      {canWrite && <Composer />}
    </section>
  )
}

interface EntryProps {
  from: string
  parts: Message["parts"]
  isLive?: boolean
  children?: ReactNode
}

function Entry({ from, parts, isLive = false, children }: EntryProps) {
  return (
    <li className="entry" aria-busy={isLive}>
      <Avatar id={from} />
      <div>
        <strong>{nameOf(from)}</strong>
        <p>{parts.map((part) => (part.type === "text" ? part.text : null))}</p>
        {children}
      </div>
    </li>
  )
}

/**
 * A request that only makes sense now: it does not show to a read-only person, nor without a
 * connection.
 */
function Ask(props: { onClick(): void; children: string }) {
  const phase = useRoomStatus(({ phase }) => phase)
  return phase === "live" && <button type="button" {...props} />
}

interface SaidProps {
  message: Message
  conversation: OpenConversation
}

/** A message the room already saved, from a person or an agent. */
function Said({ message, conversation }: SaidProps) {
  const { id, actor, parts, status, reason, stoppedBy } = message
  const waiting = conversation.waiting.filter((one) => one.id === id)
  const isLast =
    conversation.messages.at(-1) === message && !conversation.answering.length
  return (
    <Entry from={actor} parts={parts}>
      {waiting.length > 0 && (
        <p className="hint">
          Waiting for {waiting.map(({ agent }) => nameOf(agent)).join(" and ")}
          <Ask onClick={() => conversation.stop(id)}>Leave the queue</Ask>
        </p>
      )}
      {status !== "done" && (
        <p className="hint">
          {stoppedBy
            ? `Stopped by ${nameOf(stoppedBy)}`
            : (UNFINISHED[reason ?? ""] ?? "The answer did not finish")}
          {isLast && (
            <Ask onClick={() => conversation.askAgain(id)}>Ask again</Ask>
          )}
        </p>
      )}
    </Entry>
  )
}

interface OutgoingProps {
  post: OutgoingPost
  conversation: OpenConversation
}

/** A message from here that the room has not confirmed yet. */
function Outgoing({ post, conversation }: OutgoingProps) {
  const me = useMe(({ id }) => id)
  const { id, parts, state, code } = post
  const phase = useRoomStatus(({ phase }) => phase)
  const canWrite = phase !== "readonly" && phase !== "closed"
  return (
    <Entry from={me} parts={parts}>
      <p className="hint">
        {state === "sending" &&
          (phase === "live"
            ? "Sending…"
            : "Will be sent when the connection is back")}
        {state === "unsent" && "Not sent"}
        {state === "refused" &&
          (REFUSED[code ?? ""] ?? "The room did not accept it")}
        {state !== "sending" && (
          <>
            {canWrite && (
              <button type="button" onClick={() => conversation.retry(id)}>
                Try again
              </button>
            )}
            <button type="button" onClick={() => conversation.discard(id)}>
              Discard
            </button>
          </>
        )}
      </p>
    </Entry>
  )
}

/** It only takes the functions, which never change: a new message does not re-render it. */
function Composer() {
  const { post, setTyping } = useConversation(
    CONVERSATION,
    ({ post, setTyping }) => ({ post, setTyping }),
  )
  const [text, setText] = useState("")
  const [asksAgent, setAsksAgent] = useState(true)

  const send = (e: SubmitEvent | KeyboardEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    if (post({ text, to: asksAgent ? [AGENT] : [] })) setText("")
  }

  return (
    <form onSubmit={send}>
      <textarea
        aria-label="Message"
        placeholder="Write a message"
        rows={2}
        value={text}
        onChange={({ target }) => {
          setText(target.value)
          setTyping(target.value !== "")
        }}
        onKeyDown={(e) => {
          const sends = e.key === "Enter" && !e.shiftKey
          // On a keyboard with composition, this Enter only confirms the word.
          if (sends && !e.nativeEvent.isComposing) send(e)
        }}
      />
      <label>
        <input
          type="checkbox"
          checked={asksAgent}
          onChange={({ target }) => setAsksAgent(target.checked)}
        />
        Call Echo
      </label>
      <button type="submit" disabled={!text.trim()}>
        Send
      </button>
    </form>
  )
}

const RETRYING = "The conversation did not open. Trying again…"

const ERRORS: Record<string, string> = {
  disabled: "This relay is in none mode, which keeps no conversations.",
  not_found: "This conversation was deleted.",
}

const UNFINISHED: Record<string, string> = {
  disabled: "This relay has no agent turned on",
  restart: "The relay restarted in the middle of the answer",
  quiet: "The agent stopped answering",
}

const REFUSED: Record<string, string> = {
  too_big: "Too big",
  busy: "The agent's queue is full",
  day: "The room reached its daily limit",
}
