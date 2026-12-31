import { type LogRow, MAX_LOGS } from "../api/protocol.ts"
import { Json, Pre } from "../parts/body.tsx"
import { formatFull } from "../parts/format.ts"
import { Section, Unread } from "../parts/notes.tsx"
import { properties } from "../parts/properties.tsx"
import { RowNumber, RowTime } from "../parts/row.tsx"
import { useAddress } from "../state/address.ts"
import { useLive } from "../state/react.ts"
import { eventOf, logMatches, tally } from "../timeline/filters.ts"
import { Detail, Split } from "../timeline/split.tsx"
import { type RowTone, Timeline } from "../timeline/timeline.tsx"
import { PickMany, PickOne, Search, Toolbar } from "../timeline/toolbar.tsx"
import { NoLogs, NoMatch } from "./empty.tsx"
import { useList } from "./use-list.ts"

const COLUMNS =
  "grid-cols-[var(--time-col,5rem)_2.5rem_7rem_7rem_minmax(0,1fr)] @3xl/list:grid-cols-[var(--time-col,5.5rem)_3rem_9rem_9rem_minmax(0,1fr)]"

const levelOf = ({ level }: LogRow) => level
const levelName = (level: string) => (level === "warn" ? "warning" : level)

const toneOf = ({ level }: LogRow): RowTone | undefined => {
  if (level === "error") return "danger"
  return level === "warn" ? "warning" : undefined
}

/** The fields of the event as `name=value`, on one line. */
function summaryOf({ fields, message }: LogRow): string {
  if (!fields) return message
  return Object.entries(fields)
    .map(
      ([name, v]) => `${name}=${typeof v === "string" ? v : JSON.stringify(v)}`,
    )
    .join("  ")
}

function cells(row: LogRow) {
  const { at, level, room } = row
  const summary = summaryOf(row)
  return (
    <>
      <RowTime at={at} />
      <span>{levelName(level)}</span>
      <span className="truncate font-mono text-[11px]">{eventOf(row)}</span>
      <span className="truncate font-mono text-[11px]">{room}</span>
      <span
        className="truncate font-mono text-[11px] text-muted-foreground"
        title={summary}
      >
        {summary}
      </span>
    </>
  )
}

const HEAD = (
  <>
    <span>Time</span>
    <span>Level</span>
    <span>Event</span>
    <span>Room</span>
    <span>Fields</span>
  </>
)

function LogDetail({ row, onClose }: { row: LogRow; onClose: () => void }) {
  const { n, at, level, ev, room, fields, message } = row
  return (
    <Detail title={ev ?? "Text"} note={<RowNumber n={n} />} onClose={onClose}>
      {properties([
        { label: "Level", value: levelName(level) },
        { label: "Room", value: room ?? "none", mono: true },
        { label: "Time", value: formatFull(at), mono: true },
      ])}
      {fields && Object.keys(fields).length > 0 && (
        <Section title="Fields">
          <Json key={n} value={fields} label="Fields" />
        </Section>
      )}
      <Section title="As the Worker wrote it">
        <Pre>{message}</Pre>
      </Section>
    </Detail>
  )
}

export function Logs() {
  const { place, adjust } = useAddress()
  const listed = useLive(({ logs }) => logs)
  const list = useList(listed, logMatches, MAX_LOGS)
  const { rows, all, opened, select, since, bar } = list
  const row = opened === null ? undefined : all.find(({ n }) => n === opened)
  return (
    <Split
      bar={
        <Toolbar {...bar} total={all.length}>
          <Search
            value={place.q}
            onChange={(q) => adjust({ q })}
            placeholder="Search the logs"
          />
          <PickOne
            label="Level"
            all="All levels"
            choices={tally(all, levelOf).map((it) => ({
              ...it,
              label: levelName(it.value),
            }))}
            value={place.level}
            onChange={(level) => adjust({ level })}
          />
          <PickMany
            label="Event"
            all="All events"
            many="events"
            choices={tally(all, eventOf)}
            value={place.types}
            onChange={(types) => adjust({ types })}
          />
        </Toolbar>
      }
      detail={row && <LogDetail row={row} onClose={() => select(null)} />}
    >
      {rows.length ? (
        <Timeline
          rows={rows}
          label="Logs"
          columns={COLUMNS}
          head={HEAD}
          cells={cells}
          tone={toneOf}
          selected={opened}
          onSelect={select}
        />
      ) : !listed.isRead ? (
        <Unread error={listed.error}>Reading the logs…</Unread>
      ) : bar.isFiltered && all.length ? (
        <NoMatch onClear={bar.onClear} since={since} />
      ) : (
        <NoLogs />
      )}
    </Split>
  )
}
