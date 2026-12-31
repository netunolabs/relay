import {
  IconArrowsExchange,
  IconChartBar,
  IconListDetails,
  IconPlugConnected,
  type TablerIcon,
} from "@tabler/icons-react"
import { cn } from "cn"
import * as React from "react"

import type { RoomRow } from "../api/protocol.ts"
import {
  formatAgo,
  formatBytes,
  formatCount,
  formatMany,
} from "../parts/format.ts"
import { Unread } from "../parts/notes.tsx"
import { Prose } from "../parts/prose.tsx"
import { type RelayView, useAddress } from "../state/address.ts"
import { useHas, useIsCloud, useLive } from "../state/react.ts"
import { useRelayViews } from "../state/views.ts"
import { Search } from "../timeline/toolbar.tsx"
import { HeatDot, useHeat } from "./heat.tsx"
import { roomsShown } from "./rooms.ts"

const VIEWS: Record<RelayView, { name: string; icon: TablerIcon }> = {
  frames: { name: "Frames", icon: IconArrowsExchange },
  calls: { name: "Calls", icon: IconPlugConnected },
  logs: { name: "Logs", icon: IconListDetails },
  metrics: { name: "Metrics", icon: IconChartBar },
}

const item =
  "flex w-full items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-state-active"

const roomItem =
  "h-11 shrink-0 [contain-intrinsic-height:2.75rem] [content-visibility:auto]"

function RelayViews() {
  const { place, go } = useAddress()
  const { known, view: opened } = useRelayViews()
  return (
    <nav aria-label="The whole relay" className="flex flex-col gap-0.5 p-2">
      {known.map((view) => {
        const { name, icon: Icon } = VIEWS[view]
        const isOpen = place.room === null && view === opened
        return (
          <button
            key={view}
            type="button"
            aria-current={isOpen ? "page" : undefined}
            onClick={() => go({ room: null, view })}
            className={cn(item, "h-7")}
          >
            <Icon aria-hidden="true" className="size-3.5 text-icon" />
            <span className="flex-1">{name}</span>
          </button>
        )
      })}
    </nav>
  )
}

function RoomItem({ row }: { row: RoomRow }) {
  const { place, go } = useAddress()
  const isCloud = useIsCloud()
  const { name, dot } = useHeat(row)
  const { room, connections, blocks, bytes, at } = row
  const size = `${formatMany(blocks.length, "block", "blocks")}, ${formatBytes(bytes)}`
  const seen = at === null ? "" : formatAgo(at)
  const how = `${name}, ${isCloud ? seen : size}`
  const isOpen = place.room === room
  if (!room)
    return (
      <div
        className={cn(
          item,
          roomItem,
          "text-faint-foreground hover:bg-transparent",
        )}
        title="It keeps something, but nothing here says its name any more. Without it, it cannot be opened."
      >
        <HeatDot dot={dot} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">no name</span>
          <span className="block truncate text-[11px] tabular-nums">{how}</span>
        </span>
      </div>
    )
  return (
    <button
      type="button"
      data-room=""
      aria-current={isOpen ? "page" : undefined}
      onClick={() => go({ room })}
      className={cn(item, roomItem)}
    >
      <HeatDot dot={dot} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono" title={room}>
          {room}
        </span>
        <span
          className={cn(
            "block truncate text-[11px] tabular-nums",
            isOpen ? "text-muted-foreground" : "text-faint-foreground",
          )}
        >
          {how}
        </span>
      </span>
      {connections > 0 && (
        <span
          className="rounded-full bg-foreground/6 px-1.5 py-0.5 text-[11px] tabular-nums"
          title={formatMany(connections, "open connection", "open connections")}
        >
          {formatCount(connections)}
        </span>
      )}
    </button>
  )
}

/** The arrows move through the rooms, and open the focused one. From the search, down goes to the first. */
function onArrow(event: React.KeyboardEvent<HTMLElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (!step) return
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-room]"),
  ]
  const now = items.indexOf(document.activeElement as HTMLElement)
  const next = items[now + step]
  if (!next) return
  event.preventDefault()
  next.focus()
  next.click()
}

function Rooms() {
  const rooms = useLive((state) => state.rooms)
  const hasMore = useLive((state) => state.hasMoreRooms)
  const error = useLive((state) => state.roomsError)
  const canList = useHas("rooms")
  const [search, setSearch] = React.useState("")
  const shown = React.useMemo(
    () => roomsShown(rooms ?? [], search),
    [rooms, search],
  )
  return (
    <section
      aria-label="Rooms"
      onKeyDown={onArrow}
      className="flex min-h-0 flex-1 flex-col border-t"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 pr-2 pl-4">
        <h2 className="flex-1 text-xs font-medium">Rooms</h2>
        <span className="text-[11px] text-faint-foreground tabular-nums">
          {rooms && formatCount(rooms.length)}
          {hasMore && " or more"}
        </span>
      </div>
      {canList && (
        <div className="px-2 pb-2 [&>*]:w-full">
          <Search
            value={search}
            onChange={setSearch}
            placeholder="Search the rooms"
            hasHint={false}
          />
        </div>
      )}
      {!canList ? (
        <p className="px-4 text-xs leading-5 text-faint-foreground">
          <Prose>
            The list comes from the metrics, and `metrics` is missing in
            `netuno-relay.json`.
          </Prose>
        </p>
      ) : !rooms ? (
        <Unread error={error}>Reading the rooms…</Unread>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]">
          {shown.map((row, i) => (
            <RoomItem key={row.room || `no name ${i}`} row={row} />
          ))}
          {!shown.length && (
            <p className="px-2 py-3 text-xs leading-5 text-faint-foreground">
              {!rooms.length
                ? "No rooms yet. A room is created when the first tab enters."
                : hasMore
                  ? "No room in this list has that name. The list shows only the most recently active rooms."
                  : "No room has that name."}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

export function Sidebar() {
  return (
    <div className="flex w-52 shrink-0 flex-col border-r bg-sidebar xl:w-64">
      <RelayViews />
      <Rooms />
    </div>
  )
}
