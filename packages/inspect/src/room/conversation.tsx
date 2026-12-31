import type { Message, Part, Turn } from "@netunolabs/relay-contract"
import * as React from "react"

import { StatusDot } from "@/components/ui/ai-chat/status-dot"
import { Button } from "@/components/ui/button"
import { api, Refused } from "../api/client.ts"
import type { ConversationView } from "../api/protocol.ts"
import { Json } from "../parts/body.tsx"
import { formatCount, formatWhen, shortName } from "../parts/format.ts"
import { Section } from "../parts/notes.tsx"

const STATUS: Record<Message["status"], string | null> = {
  done: null,
  stopped: "stopped",
  interrupted: "interrupted",
  failed: "failed",
}

function Parts({ parts }: { parts: readonly Part[] }) {
  return parts.map((part, i) =>
    part.type === "text" ? (
      <p
        // biome-ignore lint/suspicious/noArrayIndexKey: a text has no id, and the order does not change.
        key={i}
        className="text-[13px] leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap"
      >
        {part.text}
      </p>
    ) : (
      <div key={part.id} className="flex flex-col gap-1">
        <p className="font-mono text-[11px] text-faint-foreground">
          {part.name} {part.id}
        </p>
        <Json value={part.data} label={part.name} />
      </div>
    ),
  )
}

function Post({
  who,
  by,
  note,
  at,
  children,
}: {
  who: string
  by: string | null
  note: React.ReactNode
  at: number
  children: React.ReactNode
}) {
  return (
    <li className="flex flex-col gap-1 border-b border-border-subtle py-2">
      <p className="flex items-baseline gap-2 text-xs">
        <span className="min-w-0 truncate font-medium">{shortName(who)}</span>
        {by && (
          <span className="truncate text-faint-foreground">
            for {shortName(by)}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px] text-faint-foreground tabular-nums">
          {note}
          {formatWhen(at)}
        </span>
      </p>
      {children}
    </li>
  )
}

function Said({ message }: { message: Message }) {
  const { id, seq, actor, by, at, parts, status, reason, to } = message
  const ended = STATUS[status]
  return (
    <Post
      who={actor}
      by={by}
      at={at}
      note={
        <span className="font-mono" title={id}>
          #{formatCount(seq)}
        </span>
      }
    >
      <Parts parts={parts} />
      {to && to.length > 0 && (
        <p className="text-[11px] text-faint-foreground">
          Asks {to.map(shortName).join(", ")}
        </p>
      )}
      {ended && (
        <p className="text-[11px] text-status-danger-text">
          Answer {ended}
          {reason && `: ${reason}`}
        </p>
      )}
    </Post>
  )
}

function Writing({ turn }: { turn: Turn }) {
  return (
    <Post
      who={turn.agent}
      by={turn.by}
      at={turn.at}
      note={
        <span className="flex items-center gap-1.5 text-status-info-text">
          <StatusDot tone="info" pulse className="size-1.5" />
          writing, frame {turn.v}
        </span>
      }
    >
      <Parts parts={turn.parts} />
    </Post>
  )
}

/** The older messages, which only whoever keeps the room has. */
function useOlder(
  room: string,
  conversation: string,
  first: number | undefined,
) {
  const [older, setOlder] = React.useState<readonly Message[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [isDone, setDone] = React.useState(false)
  const from = older[0]?.seq ?? first
  const more = async () => {
    if (from === undefined) return
    setError(null)
    try {
      const { messages } = await api.history(room, conversation, from)
      setOlder((now) => [...messages, ...now])
      if (!messages.length) setDone(true)
    } catch (e) {
      setError(e instanceof Refused ? e.message : String(e))
    }
  }
  const hasMore = from !== undefined && from > 1 && !isDone
  return { older, error, more, hasMore }
}

/** A conversation: the messages, the answers in progress and the queue. */
export function Conversation({
  room,
  conversation,
  view,
  hasHistory,
}: {
  room: string
  conversation: string
  view: ConversationView
  hasHistory: boolean
}) {
  const { messages, answering, waiting } = view
  const { older, error, more, hasMore } = useOlder(
    room,
    conversation,
    messages[0]?.seq,
  )
  const known = new Set(messages.map(({ seq }) => seq))
  const all = [...older.filter(({ seq }) => !known.has(seq)), ...messages]
  if (!all.length && !answering.length)
    return (
      <p className="text-xs text-faint-foreground">
        The conversation is empty. The first message shows up here.
      </p>
    )
  return (
    <>
      {hasHistory && hasMore && (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="xs" onClick={() => void more()}>
            Load the older ones
          </Button>
          {error && (
            <p role="alert" className="text-xs text-status-danger-text">
              {error}
            </p>
          )}
        </div>
      )}
      <ol aria-label={`Messages of ${conversation}`} className="flex flex-col">
        {all.map((message) => (
          <Said key={message.id} message={message} />
        ))}
        {answering.map((turn) => (
          <Writing key={turn.id} turn={turn} />
        ))}
      </ol>
      {waiting.length > 0 && (
        <Section title="In the queue">
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            {waiting.map(({ id, agent, by }) => (
              <li key={`${id} ${agent}`}>
                {shortName(by)} waits for {shortName(agent)}{" "}
                <span className="font-mono text-[11px] text-faint-foreground">
                  {id}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}
