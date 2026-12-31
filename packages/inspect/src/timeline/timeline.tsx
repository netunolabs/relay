import { IconArrowDown } from "@tabler/icons-react"
import { cn } from "cn"
import * as React from "react"

import { Button } from "@/components/ui/button"
import type { Numbered } from "../state/rows.ts"
import { useTail } from "./tail.ts"
import { ROW_PX } from "./window.ts"

const HEAD_PX = 28

export type RowTone = "danger" | "warning" | "quiet"

const tones: Record<RowTone, string> = {
  danger: "text-status-danger-text",
  warning: "text-status-warning-text",
  quiet: "text-faint-foreground",
}

export interface TimelineProps<T extends Numbered> {
  rows: readonly T[]
  /** The name of the list for a screen reader. */
  label: string
  /** The grid columns, the same in the header and in the rows. */
  columns: string
  head: React.ReactNode
  cells: (row: T) => React.ReactNode
  tone?: (row: T) => RowTone | undefined
  selected: number | null
  onSelect: (n: number | null) => void
}

/** A column that only shows up when the list is wide. */
export const WIDE_ONLY = "hidden @3xl/list:block"

const grid = "grid items-center gap-x-3 px-3 text-xs whitespace-nowrap"

interface RowProps<T extends Numbered> {
  id: string
  row: T
  index: number
  count: number
  isOpen: boolean
  columns: string
  cells: (row: T) => React.ReactNode
  tone: RowTone | undefined
  onOpen: (index: number) => void
}

function Row<T extends Numbered>(props: RowProps<T>) {
  const { id, row, index, count, isOpen, columns, cells, tone, onOpen } = props
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keys belong to the list, which has the focus.
    // biome-ignore lint/a11y/useFocusableInteractive: the focus stays on the list, through aria-activedescendant.
    <div
      id={id}
      role="option"
      aria-selected={isOpen}
      aria-setsize={count}
      aria-posinset={index + 1}
      onClick={() => onOpen(index)}
      className={cn(
        grid,
        columns,
        "h-7 cursor-default border-b border-border-subtle hover:bg-surface-recessed aria-selected:bg-state-active aria-selected:[--faint-foreground:var(--muted-foreground)]",
        tone && tones[tone],
      )}
    >
      {cells(row)}
    </div>
  )
}

/** A list of thousands of rows that grows at the end, with only the visible ones in the page. */
export function Timeline<T extends Numbered>(props: TimelineProps<T>) {
  const { rows, label, columns, head, cells, tone, selected, onSelect } = props
  const id = React.useId()
  const tail = useTail({ rows, selected, onSelect, headPx: HEAD_PX })
  const { box, window, isAway, follow, select, onScroll, onKeyDown } = tail
  const { from, to } = window
  const isDrawn = rows.slice(from, to).some(({ n }) => n === selected)
  return (
    <div className="@container/list relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={box}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none] [scrollbar-width:thin] has-[[role=listbox]:focus-visible]:inset-ring-2 has-[[role=listbox]:focus-visible]:inset-ring-ring"
      >
        <div
          aria-hidden="true"
          className={cn(
            grid,
            columns,
            "sticky top-0 z-1 h-7 border-b bg-background text-[11px] text-faint-foreground",
          )}
        >
          {head}
        </div>
        <div
          role="listbox"
          aria-label={label}
          tabIndex={0}
          onKeyDown={onKeyDown}
          aria-activedescendant={isDrawn ? `${id}-${selected}` : undefined}
          className="relative outline-none"
          style={{ height: rows.length * ROW_PX }}
        >
          <div style={{ transform: `translateY(${from * ROW_PX}px)` }}>
            {rows.slice(from, to).map((row, i) => (
              <Row
                key={row.n}
                id={`${id}-${row.n}`}
                row={row}
                index={from + i}
                count={rows.length}
                isOpen={row.n === selected}
                columns={columns}
                cells={cells}
                tone={tone?.(row)}
                onOpen={select}
              />
            ))}
          </div>
        </div>
      </div>
      {isAway && (
        <Button
          variant="raised"
          size="xs"
          onClick={follow}
          className="absolute right-4 bottom-3"
        >
          <IconArrowDown />
          Go to the end
        </Button>
      )}
    </div>
  )
}
