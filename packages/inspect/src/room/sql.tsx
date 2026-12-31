import { IconDatabase, IconKey, IconPlayerPlay } from "@tabler/icons-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Kbd } from "@/components/ui/kbd"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { api } from "../api/client.ts"
import type { RoomRow, Shelf, SqlAnswer, TableRow } from "../api/protocol.ts"
import { formatCount, formatMany, formatMs } from "../parts/format.ts"
import { Failed, Loading } from "../parts/notes.tsx"
import { useAddress } from "../state/address.ts"
import { type Asked, useAsk } from "../state/ask.ts"
import { CellView } from "./cell.tsx"

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`

/** What to look at first in a table: the last rows, if it has a single key. */
export function firstLook({ name, columns }: TableRow): string {
  const keys = columns.filter(({ isKey }) => isKey)
  const [key] = keys
  const order =
    key && keys.length === 1 ? ` ORDER BY ${quoted(key.name)} DESC` : ""
  return `SELECT * FROM ${quoted(name)}${order} LIMIT 100`
}

function Result({ answer }: { answer: SqlAnswer }) {
  const { columns, rows, isCut, ms } = answer
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p
        role="status"
        className="shrink-0 border-b px-3 py-1.5 text-[11px] text-faint-foreground tabular-nums"
      >
        {formatMany(rows.length, "row", "rows")}, in {formatMs(ms)}
        {isCut &&
          ". There are more: the screen shows only the first ones. Use LIMIT and OFFSET"}
      </p>
      <div className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]">
        <table className="min-w-full border-separate border-spacing-0 font-mono text-[11px]">
          <thead>
            <tr>
              {columns.map((name, i) => (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: two columns can have the same name.
                  key={i}
                  scope="col"
                  className="sticky top-0 border-b bg-background px-3 py-1.5 text-left font-normal whitespace-nowrap text-faint-foreground"
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a free query has no key.
              <tr key={i} className="align-baseline hover:bg-surface-recessed">
                {row.map((cell, j) => (
                  <td
                    // biome-ignore lint/suspicious/noArrayIndexKey: a column is its position.
                    key={j}
                    className="border-b border-border-subtle px-3 py-1"
                  >
                    <div className="w-max max-w-md whitespace-pre-wrap [overflow-wrap:anywhere]">
                      <CellView cell={cell} />
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Tables({
  read,
  onPick,
}: {
  read: Asked<{ tables: TableRow[] }>
  onPick: (query: string) => void
}) {
  const { data, error, again } = read
  if (error) return <Failed error={error} onRetry={again} className="px-3" />
  if (!data) return <Loading />
  if (!data.tables.length)
    return (
      <p className="p-3 text-xs text-faint-foreground">
        No tables: nobody wrote here yet, or the room went cold.
      </p>
    )
  return (
    <ul aria-label="Tables" className="flex flex-col gap-3 p-3">
      {data.tables.map((table) => (
        <li key={table.name}>
          <button
            type="button"
            onClick={() => onPick(firstLook(table))}
            className="flex w-full items-baseline gap-2 rounded-sm text-left text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="min-w-0 truncate font-mono font-medium">
              {table.name}
            </span>
            <span className="text-[11px] text-faint-foreground tabular-nums">
              {formatCount(table.rows)}
            </span>
          </button>
          <ul className="mt-0.5 font-mono text-[11px] leading-[18px] text-muted-foreground">
            {table.columns.map(({ name, type, isKey }) => (
              <li key={name} className="flex items-center gap-1.5">
                <span className="truncate">{name}</span>
                <span className="text-faint-foreground">
                  {type.toLowerCase()}
                </span>
                {isKey && (
                  <IconKey
                    role="img"
                    aria-label="key"
                    className="size-3 text-faint-foreground"
                  />
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

const isMac = /Mac/.test(navigator.userAgent)

function Editor({
  query,
  onRun,
  isRunning,
}: {
  query: string
  onRun: (query: string) => void
  isRunning: boolean
}) {
  const [text, setText] = React.useState(query)
  React.useEffect(() => setText(query), [query])
  const run = () => {
    const asked = text.trim()
    if (asked && !isRunning) onRun(asked)
  }
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b p-3">
      <textarea
        aria-label="Query"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return
          event.preventDefault()
          run()
        }}
        rows={3}
        spellCheck={false}
        placeholder="SELECT …"
        className="w-full resize-y rounded-lg border border-input bg-transparent px-3 py-2 font-mono text-xs leading-5 outline-none placeholder:text-faint-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring dark:bg-input/30"
      />
      <div className="flex items-center gap-3">
        <p className="flex-1 text-[11px] text-faint-foreground">
          Read-only, one SELECT at a time. It reads the file on disk and does
          not wake the room.
        </p>
        <Kbd>{isMac ? "⌘" : "Ctrl"} ↵</Kbd>
        <Button size="xs" onClick={run} aria-disabled={isRunning || undefined}>
          <IconPlayerPlay />
          Run
        </Button>
      </div>
    </div>
  )
}

/** The tables of the room and of its archive, read-only. */
export function Sql({ row }: { row: RoomRow }) {
  const { room, archiveBytes } = row
  const { place, adjust } = useAddress()
  const { shelf, sql } = place
  const tables = useAsk(`tables ${room} ${shelf}`, (signal) =>
    api.tables(room, shelf, signal),
  )
  const read = useAsk(sql ? `sql ${room} ${shelf} ${sql}` : null, (signal) =>
    api.sql({ room, of: shelf, query: sql }, signal),
  )
  const run = (query: string) => {
    tables.again()
    if (query === sql) read.again()
    else adjust({ sql: query })
  }
  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-52 shrink-0 flex-col border-r">
        {archiveBytes !== null && (
          <div className="flex justify-center border-b p-2">
            <SegmentedControl<Shelf>
              size="compact"
              aria-label="From which file"
              value={shelf}
              onValueChange={(next) => next && adjust({ shelf: next, sql: "" })}
            >
              <SegmentedControlItem value="room" className="text-xs">
                Room
              </SegmentedControlItem>
              <SegmentedControlItem value="archive" className="text-xs">
                Archive
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:thin]">
          <Tables read={tables} onPick={run} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <Editor
          key={shelf}
          query={sql}
          onRun={run}
          isRunning={read.isLoading}
        />
        {read.error ? (
          <Failed error={read.error} onRetry={read.again} />
        ) : read.data ? (
          <Result answer={read.data} />
        ) : sql ? (
          <Loading>Running…</Loading>
        ) : (
          <EmptyState
            icon={<IconDatabase stroke={1.5} />}
            title="Pick a table"
            description="A click on its name shows its rows. Or write a query above."
          />
        )}
      </div>
    </div>
  )
}
