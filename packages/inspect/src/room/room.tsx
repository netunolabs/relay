import { IconQuestionMark } from "@tabler/icons-react"
import type * as React from "react"

import { EmptyState } from "@/components/ui/empty-state"
import type { RoomRow } from "../api/protocol.ts"
import { Calls } from "../lists/calls.tsx"
import { Frames } from "../lists/frames.tsx"
import { formatBytes, formatMany, whenSaid } from "../parts/format.ts"
import { Unread } from "../parts/notes.tsx"
import { HeatDot, useHeat } from "../shell/heat.tsx"
import { type RoomView, useAddress } from "../state/address.ts"
import { useIsCloud, useLive } from "../state/react.ts"
import { useRoomViews } from "../state/views.ts"
import { Content } from "./content.tsx"
import { People } from "./people.tsx"
import { Sql } from "./sql.tsx"

const TABS: Record<RoomView, string> = {
  people: "People",
  content: "Content",
  frames: "Frames",
  calls: "Calls",
  sql: "SQL",
}

function onTabKey(event: React.KeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
  const now = (event.target as HTMLElement).closest('[role="tab"]')
  if (!step || !now) return
  const next = step > 0 ? now.nextElementSibling : now.previousElementSibling
  if (!(next instanceof HTMLElement)) return
  event.preventDefault()
  next.focus()
  next.click()
}

function Tabs({ view, known }: { view: RoomView; known: RoomView[] }) {
  const { go } = useAddress()
  return (
    <div
      role="tablist"
      aria-label="Room views"
      onKeyDown={onTabKey}
      className="flex shrink-0 gap-4 border-b px-3"
    >
      {known.map((tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          id={`tab-${tab}`}
          aria-selected={tab === view}
          aria-controls="tab-panel"
          tabIndex={tab === view ? 0 : -1}
          onClick={() => go({ view: tab })}
          className="-mb-px h-8 rounded-t-sm border-b-2 border-transparent text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-selected:border-emphasis aria-selected:font-medium aria-selected:text-foreground"
        >
          {TABS[tab]}
        </button>
      ))}
    </div>
  )
}

function How({ row }: { row: RoomRow }) {
  const isCloud = useIsCloud()
  const { name, about, dot } = useHeat(row)
  const { connections, bytes, archiveBytes, at } = row
  return (
    <p className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground tabular-nums">
      <HeatDot dot={dot} />
      <span title={about}>{name}</span>
      <span className="truncate text-faint-foreground">
        {formatMany(connections, "connection", "connections")}
        {!isCloud && `, ${formatBytes(bytes)} in the room`}
        {archiveBytes !== null &&
          `, ${formatBytes(archiveBytes)} in the archive`}
        {at !== null && `, ${isCloud ? "seen" : "changed"} ${whenSaid(at)}`}
      </span>
    </p>
  )
}

function Header({ room, row }: { room: string; row: RoomRow | undefined }) {
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 px-3 text-xs">
      <h2 className="min-w-0 truncate font-mono text-[13px] font-medium">
        {room}
      </h2>
      {row && <How row={row} />}
    </header>
  )
}

const VIEWS: Record<
  Exclude<RoomView, "frames" | "calls">,
  React.ComponentType<{ row: RoomRow }>
> = { people: People, content: Content, sql: Sql }

function Shown({ view, row }: { view: RoomView; row: RoomRow | undefined }) {
  const isRead = useLive(({ rooms }) => rooms !== null)
  const error = useLive(({ roomsError }) => roomsError)
  const hasMore = useLive(({ hasMoreRooms }) => hasMoreRooms)
  const isCloud = useIsCloud()
  if (view === "frames") return <Frames />
  if (view === "calls") return <Calls />
  const View = VIEWS[view]
  if (row) return <View row={row} />
  if (!isRead) return <Unread error={error}>Reading the rooms…</Unread>
  if (isCloud)
    return (
      <EmptyState
        icon={<IconQuestionMark stroke={1.5} />}
        title="This room is not in the list"
        description={
          hasMore
            ? "There are more rooms than this list shows: it has only the most recently active ones of the last 24 h."
            : "It covers the last 24 h, and a new room takes a few minutes to arrive."
        }
      />
    )
  return (
    <EmptyState
      icon={<IconQuestionMark stroke={1.5} />}
      title="This relay has no such room"
      description="A room is created when the first tab enters. If it existed before, it was deleted, or it is in another .relay folder."
    />
  )
}

export function Room({ room }: { room: string }) {
  const row = useLive(({ rooms }) => rooms?.find((it) => it.room === room))
  const { view, known } = useRoomViews()
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Header room={room} row={row} />
      {view && (
        <>
          <Tabs view={view} known={known} />
          <div
            id="tab-panel"
            role="tabpanel"
            aria-labelledby={`tab-${view}`}
            className="flex min-h-0 flex-1 flex-col"
          >
            <Shown key={`${room} ${view}`} view={view} row={row} />
          </div>
        </>
      )}
    </main>
  )
}
