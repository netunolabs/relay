import { cn } from "cn"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { api } from "../api/client.ts"
import { type CallDetail, type CallRow, MAX_CALLS } from "../api/protocol.ts"
import { BodyView } from "../parts/body.tsx"
import {
  formatBytes,
  formatFull,
  formatMs,
  formatStamp,
} from "../parts/format.ts"
import { Failed, Loading, Unread } from "../parts/notes.tsx"
import { properties } from "../parts/properties.tsx"
import { RowNumber, RowTime } from "../parts/row.tsx"
import { useAddress } from "../state/address.ts"
import { type Asked, useAsk } from "../state/ask.ts"
import { useIsCloud, useLive, useSession } from "../state/react.ts"
import {
  callMatches,
  FAILED,
  isFailed,
  routeOf,
  tally,
} from "../timeline/filters.ts"
import { Detail, Split } from "../timeline/split.tsx"
import { type RowTone, Timeline, WIDE_ONLY } from "../timeline/timeline.tsx"
import { PickMany, PickOne, Search, Toolbar } from "../timeline/toolbar.tsx"
import { NoCalls, NoMatch } from "./empty.tsx"
import { useList } from "./use-list.ts"

const NARROW = {
  room: "grid-cols-[var(--time-col,5rem)_4.5rem_5.5rem_minmax(0,1fr)_4rem]",
  all: "grid-cols-[var(--time-col,5rem)_4.5rem_5.5rem_7rem_minmax(0,1fr)_4rem]",
}
const WIDE = {
  room: "@3xl/list:grid-cols-[var(--time-col,5.5rem)_5.5rem_7rem_minmax(0,1fr)_4.5rem_8rem]",
  all: "@3xl/list:grid-cols-[var(--time-col,5.5rem)_5.5rem_7rem_9rem_minmax(0,1fr)_4.5rem_8rem]",
}
const CLOUD = {
  room: "grid-cols-[var(--time-col,5rem)_4.5rem_minmax(0,1fr)_4rem]",
  all: "grid-cols-[var(--time-col,5rem)_4.5rem_minmax(0,1fr)_minmax(0,1fr)_4rem]",
}

const LEG: Record<CallRow["leg"], string> = {
  api: "your API",
  agent: "the agent",
  nobody: "nobody: the URL is not the API's nor the agent's",
}

const toneOf = (row: CallRow): RowTone | undefined =>
  isFailed(row) ? "danger" : undefined

function statusOf({ status, failure }: CallRow): string {
  if (failure) return failure
  return status === null ? "waiting…" : String(status)
}

const timeOf = ({ totalMs, ms }: CallRow): string => {
  if (totalMs !== null) return formatMs(totalMs)
  return ms === null ? "" : "arriving…"
}

interface Shape {
  isGlobal: boolean
  /** The cloud does not keep the URL, nor what was sent and received. */
  isCloud: boolean
}

const columnsOf = ({ isGlobal, isCloud }: Shape): string => {
  const which = isGlobal ? "all" : "room"
  return isCloud ? CLOUD[which] : cn(NARROW[which], WIDE[which])
}

function callCells(row: CallRow, { isGlobal, isCloud }: Shape) {
  const { at, room, address, sentBytes, receivedBytes } = row
  const provoked = row.provoked && (
    <span className="mr-2 rounded-full bg-status-warning/12 px-1.5 py-0.5 text-[11px] text-status-warning-text">
      Provoked: {row.provoked}
    </span>
  )
  return (
    <>
      <RowTime at={at} />
      <span className="truncate font-mono text-[11px]">{routeOf(row)}</span>
      <span
        className={cn(
          "truncate font-mono text-[11px]",
          row.status !== null && !isFailed(row) && "text-status-success-text",
        )}
      >
        {isCloud && provoked}
        {statusOf(row)}
      </span>
      {isGlobal && (
        <span className="truncate font-mono text-[11px]">{room}</span>
      )}
      {!isCloud && (
        <span className="truncate text-muted-foreground" title={address}>
          {provoked}
          {address}
        </span>
      )}
      <span className="text-right text-[11px] tabular-nums">{timeOf(row)}</span>
      {!isCloud && (
        <span
          className={cn(
            WIDE_ONLY,
            "text-right text-[11px] text-faint-foreground tabular-nums",
          )}
        >
          {formatBytes(sentBytes)} → {formatBytes(receivedBytes)}
        </span>
      )}
    </>
  )
}

function Head({ isGlobal, isCloud }: Shape) {
  return (
    <>
      <span>Time</span>
      <span>Route</span>
      <span>Answer</span>
      {isGlobal && <span>Room</span>}
      {!isCloud && <span>URL</span>}
      <span className="text-right">Took</span>
      {!isCloud && (
        <span className={cn(WIDE_ONLY, "text-right")}>Sent → received</span>
      )}
    </>
  )
}

const waited = (ms: number | null): string =>
  ms === null ? "not yet" : formatMs(ms)

function Opened({ call }: { call: CallRow }) {
  const isCloud = useIsCloud()
  const { leg, room, address, method, status, failure, ms, totalMs } = call
  return (
    <>
      {call.provoked && (
        <p className="text-xs text-status-warning-text">
          Someone provoked this: {call.provoked}.
        </p>
      )}
      {properties([
        { label: "To", value: LEG[leg] },
        // In production it comes from `netuno-relay.json`, which may not say it.
        ...(address
          ? [
              {
                label: "URL",
                value: `${method} ${address}`,
                mono: true,
                copyText: address,
              },
            ]
          : []),
        { label: "Room", value: room ?? "none", mono: true },
        {
          label: "Answer",
          value: failure ?? (status === null ? "not yet" : status),
          mono: true,
        },
        {
          label: "Time",
          value: isCloud ? formatStamp(call.at) : formatFull(call.at),
          mono: true,
        },
        ...(isCloud
          ? [{ label: "Took", value: waited(totalMs) }]
          : [
              { label: "Until it answered", value: waited(ms) },
              { label: "Until it ended", value: waited(totalMs) },
            ]),
      ])}
    </>
  )
}

function Bodies({ asked }: { asked: Asked<CallDetail> }) {
  const { data, error, again } = asked
  if (useIsCloud())
    return (
      <p className="text-xs text-faint-foreground">
        The cloud does not keep what was sent and received.
      </p>
    )
  if (error) return <Failed error={error} onRetry={again} />
  if (!data) return <Loading />
  return (
    <>
      <BodyView title="Sent" body={data.sent} />
      <BodyView title="Received" body={data.received} />
    </>
  )
}

function CallDetailView({
  row,
  n,
  onClose,
}: {
  row: CallRow | undefined
  n: number
  onClose: () => void
}) {
  const isCloud = useIsCloud()
  // The answer arrives later: each change of the row asks for the bodies again.
  const version = `${row?.status} ${row?.totalMs}`
  const key = isCloud ? null : `call ${n}`
  const asked = useAsk(key, (signal) => api.call(n, signal), version)
  const call = asked.data ?? row
  return (
    <Detail
      title={call ? routeOf(call) : "Call"}
      note={<RowNumber n={n} />}
      onClose={onClose}
    >
      {call && <Opened call={call} />}
      <Bodies key={n} asked={asked} />
    </Detail>
  )
}

const roomOf = ({ room }: CallRow) => room

/** Each request to the API and to the agent, of one room or of all. */
export function Calls() {
  const { place, adjust, go } = useAddress()
  const { room } = place
  const session = useSession()
  const listed = useLive(({ calls }) => calls)
  // Before the paint: the list of all rooms would say that this one has none.
  React.useLayoutEffect(() => session.readCallsOf(room), [session, room])
  const list = useList(listed, callMatches, MAX_CALLS)
  const { rows, all, opened, select, since, bar } = list
  const here = React.useMemo(
    () => (room ? all.filter((row) => row.room === room) : all),
    [all, room],
  )
  const isGlobal = room === null
  const shape = { isGlobal, isCloud: useIsCloud() }
  const isOnlyFailed = place.level === FAILED
  return (
    <Split
      bar={
        <Toolbar {...bar} total={here.length}>
          <Search
            value={place.q}
            onChange={(q) => adjust({ q })}
            placeholder="Search the calls"
          />
          <PickMany
            label="Route"
            all="All routes"
            many="routes"
            choices={tally(here, routeOf)}
            value={place.types}
            onChange={(types) => adjust({ types })}
          />
          {isGlobal && (
            <PickOne
              label="Room"
              all="All rooms"
              choices={tally(here, roomOf)}
              value={null}
              onChange={(room) => go({ room, view: "calls" })}
            />
          )}
          <Button
            variant={isOnlyFailed ? "secondary" : "ghost"}
            size="xs"
            aria-pressed={isOnlyFailed}
            onClick={() => adjust({ level: isOnlyFailed ? null : FAILED })}
          >
            Failed only
          </Button>
        </Toolbar>
      }
      detail={
        opened !== null && (
          <CallDetailView
            n={opened}
            row={all.find(({ n }) => n === opened)}
            onClose={() => select(null)}
          />
        )
      }
    >
      {rows.length ? (
        <Timeline
          key={room}
          rows={rows}
          label="Calls"
          columns={columnsOf(shape)}
          head={<Head {...shape} />}
          cells={(row) => callCells(row, shape)}
          tone={toneOf}
          selected={opened}
          onSelect={select}
        />
      ) : !listed.isRead ? (
        <Unread error={listed.error}>Reading the calls…</Unread>
      ) : bar.isFiltered && here.length ? (
        <NoMatch onClear={bar.onClear} since={since} />
      ) : (
        <NoCalls />
      )}
    </Split>
  )
}
