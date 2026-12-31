import { IconArrowsExchange, IconBolt, IconUsers } from "@tabler/icons-react"
import { cn } from "cn"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { api } from "../api/client.ts"
import type { LineRow, RoomRow } from "../api/protocol.ts"
import { Json } from "../parts/body.tsx"
import {
  formatBytes,
  formatClock,
  formatCount,
  formatMany,
  formatWhen,
} from "../parts/format.ts"
import { Failed, Section } from "../parts/notes.tsx"
import { useNow } from "../parts/now.ts"
import { properties } from "../parts/properties.tsx"
import { useAddress } from "../state/address.ts"
import { useAsk } from "../state/ask.ts"
import { useHas, useIsCloud, useLive } from "../state/react.ts"
import { Detail, Split } from "../timeline/split.tsx"
import { type Attendee, attendeesOf } from "./attendees.ts"
import { useWake, WakeBar, WakeNotice } from "./wake.tsx"

const LEVEL: Record<string, string> = { read: "read-only", write: "writer" }
const levelName = (level: string | null) => LEVEL[level ?? ""] ?? level ?? "?"

const delayName = ({ delay }: LineRow) =>
  delay && `+${delay.ms} ms${delay.jitter ? ` ± ${delay.jitter}` : ""}`

function Tags({ line }: { line: LineRow | null }) {
  const said = line ? [line.isFrozen && "frozen", delayName(line)] : []
  return said.filter(Boolean).map((tag) => (
    <span
      key={`${tag}`}
      className="rounded-full bg-status-warning/12 px-1.5 py-0.5 text-[11px] text-status-warning-text"
    >
      {tag}
    </span>
  ))
}

const COLUMNS =
  "grid grid-cols-[minmax(7rem,1.2fr)_minmax(6rem,1fr)_3.5rem_4rem_7.5rem_4rem] items-center gap-x-3 px-3"

function Row({
  who,
  isOpen,
  onOpen,
}: {
  who: Attendee
  isOpen: boolean
  onOpen: () => void
}) {
  const { name, actor, by, level, line } = who
  return (
    <li>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={onOpen}
        className={cn(
          COLUMNS,
          "h-9 w-full border-b border-border-subtle text-left text-xs outline-none hover:bg-surface-recessed focus-visible:inset-ring-2 focus-visible:inset-ring-ring aria-expanded:bg-state-active aria-expanded:[--faint-foreground:var(--muted-foreground)]",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium">{name}</span>
          <Tags line={line} />
        </span>
        <span className="truncate font-mono text-[11px] text-muted-foreground">
          {actor ?? "?"}
          {by && ` for ${by}`}
        </span>
        <span className="text-muted-foreground">{levelName(level)}</span>
        <span className="font-mono text-[11px] text-muted-foreground">
          {line?.id ?? "no tab"}
        </span>
        <span className="truncate text-[11px] text-faint-foreground tabular-nums">
          {line &&
            `${formatCount(line.sent.frames)} ↑ ${formatCount(line.received.frames)} ↓`}
        </span>
        <span className="text-right text-[11px] text-faint-foreground tabular-nums">
          {line && formatClock(line.at)}
        </span>
      </button>
    </li>
  )
}

/** The connection that entered with a ticket outlives it: the room asks for another in time. */
function expiryOf(exp: unknown, now: number): string {
  if (typeof exp !== "number") return "unknown"
  const at = exp * 1_000
  return at > now ? formatClock(at) : `${formatClock(at)}, expired`
}

function Ticket({ who }: { who: Attendee }) {
  const now = useNow(1_000)
  const { ticket } = who
  if (!ticket) return null
  const { claims, header } = ticket
  return (
    <Section title="The ticket, without the signature">
      {properties([
        { label: "Valid until", value: expiryOf(claims.exp, now), mono: true },
        { label: "Key", value: String(header.kid ?? "?"), mono: true },
      ])}
      <Json value={claims} label="Ticket" />
    </Section>
  )
}

function Presence({ who, isRead }: { who: Attendee; isRead: boolean }) {
  const { here, line } = who
  if (!here)
    return (
      <Section title="Presence">
        <p className="text-xs text-faint-foreground">
          {isRead
            ? "The room does not show this tab: it is still entering, or it dropped."
            : "Only the room knows. Read the presence, at the top of the list."}
        </p>
      </Section>
    )
  return (
    <>
      <Section title="What it shares">
        <Json value={here.state} label="Presence" />
      </Section>
      {here.kit && (
        <Section title="What the client shares">
          <Json value={here.kit} label="Cursor and typing" />
        </Section>
      )}
      {!line && (
        <p className="text-xs text-faint-foreground">
          No tab: your app's server shows it in the room.
        </p>
      )}
    </>
  )
}

function Opened({ who, isRead }: { who: Attendee; isRead: boolean }) {
  const { go, adjust } = useAddress()
  const canProvoke = useHas("chaos")
  const { line, here, actor } = who
  return (
    <>
      {properties([
        { label: "Who", value: actor ?? "?", mono: true },
        ...(who.by ? [{ label: "For", value: who.by, mono: true }] : []),
        { label: "Level", value: levelName(who.level) },
        {
          label: "Connection",
          value: here?.id ?? line?.connection ?? "no id yet",
          mono: true,
        },
        ...(line
          ? [
              { label: "Tab", value: line.id, mono: true },
              { label: "Entered at", value: formatWhen(line.at), mono: true },
              {
                label: "Sent",
                value: `${formatMany(line.sent.frames, "frame", "frames")}, ${formatBytes(line.sent.bytes)}`,
              },
              {
                label: "Received",
                value: `${formatMany(line.received.frames, "frame", "frames")}, ${formatBytes(line.received.bytes)}`,
              },
            ]
          : []),
      ])}
      {line && (
        <div className="flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="xs"
            onClick={() => go({ view: "frames", line: line.id })}
          >
            <IconArrowsExchange />
            See the frames of this tab
          </Button>
          {canProvoke && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => adjust({ chaos: true, aim: line.id })}
            >
              <IconBolt />
              Provoke a fault in it
            </Button>
          )}
        </div>
      )}
      <Presence who={who} isRead={isRead} />
      <Ticket who={who} />
    </>
  )
}

/** Who is in the room: the tabs that the door sees and, if someone asks, the presence of each person. */
export function People({ row }: { row: RoomRow }) {
  const { room, heat } = row
  const { place, adjust } = useAddress()
  const hasLines = useHas("frames")
  const lines = useLive((state) => state.lines)
  const { isAsked, ask } = useWake(room, "people", heat)
  const read = useAsk(isAsked ? `people ${room}` : null, (signal) =>
    api.people(room, signal),
  )
  const all = React.useMemo(
    () =>
      attendeesOf(
        lines.filter((line) => line.room === room),
        read.data?.people ?? null,
      ),
    [lines, room, read.data],
  )
  const opened = all.find(({ id }) => id === place.line)
  const open = (id: string | null) => adjust({ line: id })
  return (
    <Split
      detail={
        opened && (
          <Detail
            title={opened.name}
            note={opened.actor}
            onClose={() => open(null)}
          >
            <Opened key={opened.id} who={opened} isRead={read.data !== null} />
          </Detail>
        )
      }
    >
      {isAsked ? (
        <WakeBar room={room} what="the presence" reads={[read]} />
      ) : (
        <WakeNotice what="the presence" heat={heat} onAsk={ask} />
      )}
      {read.error && !read.data && (
        <Failed
          error={read.error}
          onRetry={read.again}
          className="m-0 mx-auto py-4"
        />
      )}
      {!hasLines && !isAsked && (
        <p className="px-3 py-3 text-xs text-faint-foreground">
          The cloud says how many are in the room, not who they are. Only the
          room itself can tell.
        </p>
      )}
      {all.length ? (
        <div className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]">
          <div
            aria-hidden="true"
            className={cn(
              COLUMNS,
              "sticky top-0 h-7 border-b bg-background text-[11px] text-faint-foreground",
            )}
          >
            <span>Name</span>
            <span>Who</span>
            <span>Level</span>
            <span>Tab</span>
            <span>Frames</span>
            <span className="text-right">Entered</span>
          </div>
          <ul aria-label="People in the room">
            {all.map((who) => (
              <Row
                key={who.id}
                who={who}
                isOpen={who === opened}
                onOpen={() => open(who === opened ? null : who.id)}
              />
            ))}
          </ul>
        </div>
      ) : (
        (read.data || (hasLines && !read.error)) && <Nobody />
      )}
    </Split>
  )
}

function Nobody() {
  const isCloud = useIsCloud()
  return (
    <EmptyState
      icon={<IconUsers stroke={1.5} />}
      title="Nobody in this room now"
      description={
        isCloud
          ? undefined
          : "Whoever opens the room in your app shows up here right away."
      }
    />
  )
}
