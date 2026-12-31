import { IconArrowDown, IconArrowUp } from "@tabler/icons-react"
import { cn } from "cn"
import * as React from "react"

import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { type FrameRow, MAX_FRAMES } from "../api/protocol.ts"
import { formatBytes, shortName } from "../parts/format.ts"
import { Unread } from "../parts/notes.tsx"
import { isLost, isQuiet } from "../parts/quiet.ts"
import { RowTime } from "../parts/row.tsx"
import { useAddress } from "../state/address.ts"
import { useLive } from "../state/react.ts"
import { frameMatches, tally } from "../timeline/filters.ts"
import { Split } from "../timeline/split.tsx"
import { type RowTone, Timeline, WIDE_ONLY } from "../timeline/timeline.tsx"
import { PickMany, PickOne, Search, Toolbar } from "../timeline/toolbar.tsx"
import { NoFrames, NoMatch } from "./empty.tsx"
import { FrameDetailView } from "./frame-detail.tsx"
import { useList } from "./use-list.ts"

const COLUMNS = {
  room: "grid-cols-[5rem_0.875rem_4.5rem_5rem_minmax(0,1fr)] @3xl/list:grid-cols-[5.5rem_0.875rem_5.5rem_7rem_minmax(0,1fr)_4rem]",
  all: "grid-cols-[5rem_0.875rem_4.5rem_5rem_7rem_minmax(0,1fr)] @3xl/list:grid-cols-[5.5rem_0.875rem_5.5rem_7rem_9rem_minmax(0,1fr)_4rem]",
}

const BAD = new Set(["refused", "shut", "ws:close", "ws:lost", "?"])
/** How `meaning.ts` in the CLI ends the text of a failed answer. What someone wrote ends in a quote. */
const UNANSWERED = /(?:did not answer|interrupted)(?: \([^"]*\))?$/

export function toneOf(row: FrameRow): RowTone | undefined {
  const { type, about } = row
  if (isQuiet(row)) return "quiet"
  if (BAD.has(type)) return "danger"
  const isFailed = type === "message" && UNANSWERED.test(about)
  return isFailed ? "warning" : undefined
}

function WayIcon({ way }: { way: FrameRow["way"] }) {
  const [Icon, label, color] =
    way === "sent"
      ? [IconArrowUp, "from tab to room", "text-chart-2"]
      : [IconArrowDown, "from room to tab", "text-chart-1"]
  return (
    <span title={label}>
      <Icon
        aria-hidden="true"
        className={cn("size-3.5", color)}
        stroke={2.25}
      />
      <span className="sr-only">{label}</span>
    </span>
  )
}

function frameCells(row: FrameRow, isGlobal: boolean) {
  const { at, way, type, room, person, name, about, bytes } = row
  return (
    <>
      <RowTime at={at} />
      {isLost(row) ? <span /> : <WayIcon way={way} />}
      <span className="truncate font-mono text-[11px]">{type}</span>
      <span className="truncate" title={person ?? undefined}>
        {name || (person ? shortName(person) : "?")}
      </span>
      {isGlobal && (
        <span className="truncate font-mono text-[11px]">{room}</span>
      )}
      <span className="truncate text-muted-foreground" title={about}>
        {about}
      </span>
      <span
        className={cn(
          WIDE_ONLY,
          "text-right text-[11px] text-faint-foreground tabular-nums",
        )}
      >
        {!isLost(row) && formatBytes(bytes)}
      </span>
    </>
  )
}

function Head({ isGlobal }: { isGlobal: boolean }) {
  return (
    <>
      <span>Time</span>
      <span />
      <span>Type</span>
      <span>Person</span>
      {isGlobal && <span>Room</span>}
      <span>What it says</span>
      <span className={cn(WIDE_ONLY, "text-right")}>Size</span>
    </>
  )
}

const typeOf = ({ type }: FrameRow) => type
const roomOf = ({ room }: FrameRow) => room
const personOf = ({ person }: FrameRow) => person

function Filters({ all }: { all: readonly FrameRow[] }) {
  const { place, adjust, go } = useAddress()
  const names = React.useMemo(
    () => new Map(all.map(({ person, name }) => [person, name])),
    [all],
  )
  const people = tally(all, personOf).map(({ value, count }) => {
    const name = names.get(value)
    return { value, count, label: name ? `${name} (${value})` : value }
  })
  return (
    <>
      <Search
        value={place.q}
        onChange={(q) => adjust({ q })}
        placeholder="Search the frames"
      />
      <PickMany
        label="Frame type"
        all="All types"
        many="types"
        choices={tally(all, typeOf)}
        value={place.types}
        onChange={(types) => adjust({ types })}
      />
      <PickOne
        label="Person"
        all="All people"
        choices={people}
        value={place.person}
        onChange={(person) => adjust({ person })}
      />
      {!place.room && (
        <PickOne
          label="Room"
          all="All rooms"
          choices={tally(all, roomOf)}
          value={null}
          onChange={(room) => go({ room, view: "frames" })}
        />
      )}
      {place.line && (
        <PickOne
          label="Tab"
          all="All tabs"
          choices={[{ value: place.line, label: `Tab ${place.line}` }]}
          value={place.line}
          onChange={(line) => adjust({ line })}
        />
      )}
      <SegmentedControl
        size="compact"
        aria-label="Direction"
        value={place.way ?? "both"}
        onValueChange={(way) =>
          adjust({ way: way === "sent" || way === "received" ? way : null })
        }
      >
        <SegmentedControlItem value="both" className="px-2 text-xs">
          All
        </SegmentedControlItem>
        <SegmentedControlItem
          value="sent"
          aria-label="From tab to room"
          title="From tab to room"
          className="px-1.5"
        >
          <WayIcon way="sent" />
        </SegmentedControlItem>
        <SegmentedControlItem
          value="received"
          aria-label="From room to tab"
          title="From room to tab"
          className="px-1.5"
        >
          <WayIcon way="received" />
        </SegmentedControlItem>
      </SegmentedControl>
    </>
  )
}

/** What goes through the WebSockets, of one room or of all. */
export function Frames() {
  const { place } = useAddress()
  const { room } = place
  const listed = useLive(({ frames }) => frames)
  const { rows, all, opened, select, since, bar } = useList(
    listed,
    frameMatches,
    MAX_FRAMES,
  )
  const here = React.useMemo(
    () => (room ? all.filter((row) => row.room === room) : all),
    [all, room],
  )
  const isGlobal = room === null
  return (
    <Split
      bar={
        <Toolbar {...bar} total={here.length}>
          <Filters all={here} />
        </Toolbar>
      }
      detail={
        opened !== null && (
          <FrameDetailView n={opened} onClose={() => select(null)} />
        )
      }
    >
      {rows.length ? (
        <Timeline
          key={room}
          rows={rows}
          label="Frames"
          columns={isGlobal ? COLUMNS.all : COLUMNS.room}
          head={<Head isGlobal={isGlobal} />}
          cells={(row) => frameCells(row, isGlobal)}
          tone={toneOf}
          selected={opened}
          onSelect={select}
        />
      ) : !listed.isRead ? (
        <Unread error={listed.error}>Reading the frames…</Unread>
      ) : bar.isFiltered && here.length ? (
        <NoMatch onClear={bar.onClear} since={since} />
      ) : (
        <NoFrames room={room} />
      )}
    </Split>
  )
}
