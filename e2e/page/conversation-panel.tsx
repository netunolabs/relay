import {
  type OpenConversation,
  useConversation,
  useRoomStatus,
} from "@netunolabs/relay-client/react"
import {
  type Message,
  type Part,
  questionsOf,
  type Turn,
} from "@netunolabs/relay-contract"
import { type FormEvent, type KeyboardEvent, useState } from "react"
import {
  CONVERSATION_OVER,
  outgoingLabel,
  reasonLabel,
  waitingLabel,
} from "./labels.ts"
import { visit } from "./visit.ts"

const AGENT = "agent:writer"

const Parts = ({ parts }: { parts: readonly Part[] }) =>
  parts.map((part) =>
    part.type === "text" ? (
      <p key="text">{part.text}</p>
    ) : (
      <p key={part.id}>
        <code>
          {part.name}: {JSON.stringify(part.data)}
        </code>
      </p>
    ),
  )

const nameOf = (actor: string) => actor.slice(actor.indexOf(":") + 1)

/** The room asks again only for the last answer of an agent, and only once. */
function canAskAgain(
  { messages, answering, waiting }: OpenConversation,
  answer: Message,
): boolean {
  const { id, actor, status } = answer
  const last = messages.findLast((m) => m.actor === actor && m.replyTo)
  if (last?.id !== id || status === "done") return false
  const asked = [
    ...waiting.filter(({ agent }) => agent === actor).map((w) => w.id),
    ...answering.filter(({ agent }) => agent === actor).flatMap(questionsOf),
  ]
  return !questionsOf(answer).some((question) => asked.includes(question))
}

function Said({ message, view }: { message: Message; view: OpenConversation }) {
  const { id, actor, by, parts, status, reason, stoppedBy } = message
  const waiting = view.waiting.filter((w) => w.id === id)
  return (
    <li data-status={status}>
      <strong>{nameOf(actor)}</strong>
      {by && <span className="hint"> for {nameOf(by)}</span>}
      <Parts parts={parts} />
      {stoppedBy && <p className="hint">Stopped by {nameOf(stoppedBy)}</p>}
      {reason && <p className="hint">Did not finish: {reasonLabel(reason)}</p>}
      {waiting.length > 0 && (
        <p className="hint">
          {waitingLabel(waiting.map(({ agent }) => nameOf(agent)))}{" "}
          <button type="button" onClick={() => view.stop(id)}>
            Take out of the queue
          </button>
        </p>
      )}
      {canAskAgain(view, message) && (
        <button type="button" onClick={() => view.askAgain(id)}>
          Ask again
        </button>
      )}
    </li>
  )
}

function Answering({ turn, onStop }: { turn: Turn; onStop: () => void }) {
  return (
    <li data-status="answering">
      <strong>{nameOf(turn.agent)}</strong>
      <span className="hint"> is answering {nameOf(turn.by)}</span>
      <Parts parts={turn.parts} />
      <button type="button" onClick={onStop}>
        Stop
      </button>
    </li>
  )
}

function Outgoing({ view }: { view: OpenConversation }) {
  return view.outgoing.map((post) => (
    <li key={post.id} data-status={post.state}>
      <strong>{visit.name}</strong>
      <Parts parts={post.parts} />
      <p className="hint">{outgoingLabel(post)}</p>
      {post.state !== "sending" && (
        <>
          <button type="button" onClick={() => view.retry(post.id)}>
            Try again
          </button>
          <button type="button" onClick={() => view.discard(post.id)}>
            Discard
          </button>
        </>
      )}
    </li>
  ))
}

function Composer({ conversation }: { conversation: string }) {
  const post = useConversation(conversation, (c) => c.post)
  const setTyping = useConversation(conversation, (c) => c.setTyping)
  const [text, setText] = useState("")
  const [asks, setAsks] = useState(true)
  const send = (e: FormEvent | KeyboardEvent) => {
    e.preventDefault()
    const to = asks ? [AGENT] : []
    if (text.trim() && post({ text, to })) setText("")
  }
  return (
    <form onSubmit={send}>
      <textarea
        aria-label="Message"
        rows={2}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setTyping(e.target.value !== "")
        }}
        onKeyDown={(e) => {
          const composing = e.nativeEvent.isComposing
          if (e.key === "Enter" && !e.shiftKey && !composing) send(e)
        }}
      />
      <button type="submit">Send</button>
      <label>
        <input
          type="checkbox"
          checked={asks}
          onChange={(e) => setAsks(e.target.checked)}
        />{" "}
        Ask the writer
      </label>
      <p className="hint">
        The writer repeats what it hears. Start with <code>/search</code>,{" "}
        <code>/slow</code>, <code>/error</code>, <code>/silence</code>,{" "}
        <code>/nothing</code> or <code>/cut</code> to make it do something else.
      </p>
    </form>
  )
}

/** A conversation with the other people and an agent that follows a script. */
export function ConversationPanel({
  conversation,
  title,
}: {
  conversation: string
  title: string
}) {
  const phase = useRoomStatus((status) => status.phase)
  const view = useConversation(conversation)
  const { messages, answering, typing, stop, isLoading, error } = view
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {isLoading && <p className="hint">Opening…</p>}
      {CONVERSATION_OVER[error ?? ""] && (
        <p className="notice">{CONVERSATION_OVER[error ?? ""]}.</p>
      )}
      <ol className="messages" aria-label="Messages">
        {messages.map((message) => (
          <Said key={message.id} message={message} view={view} />
        ))}
        {answering.map((turn) => (
          <Answering key={turn.id} turn={turn} onStop={() => stop(turn.id)} />
        ))}
        <Outgoing view={view} />
      </ol>
      <p className="hint" aria-live="polite">
        {typing.length > 0 && `${typing.map((p) => p.name).join(", ")} typing…`}
      </p>
      {phase !== "readonly" && phase !== "closed" && (
        <Composer conversation={conversation} />
      )}
    </section>
  )
}
