import {
  IconFilter,
  IconPlayerPause,
  IconPlayerPlay,
  IconSearch,
} from "@tabler/icons-react"
import type * as React from "react"

import { Button } from "@/components/ui/button"
import { Input, InputClear, InputGroup } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { formatCount, formatMany, formatWhen } from "../parts/format.ts"

/** What the `/` key looks for to move the focus. */
export const SEARCH = "data-search"

export function Search({
  value,
  onChange,
  placeholder,
  hasHint = true,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  /** Whether the field shows the `/` key: only the one of the list does, where the key goes first. */
  hasHint?: boolean
}) {
  return (
    <InputGroup className="h-7 w-52 min-w-28 shrink rounded-md has-[>svg:first-child]:ps-2 [&>svg]:size-3.5">
      <IconSearch aria-hidden="true" />
      <Input
        {...{ [SEARCH]: "" }}
        value={value}
        onValueChange={onChange}
        aria-label={placeholder}
        aria-keyshortcuts={hasHint ? "/" : undefined}
        placeholder={placeholder}
        spellCheck={false}
        className="px-2 text-xs md:text-xs"
      />
      {hasHint && !value && <Kbd className="me-1.5 h-4 min-w-4">/</Kbd>}
      <InputClear aria-label="Clear the search" className="me-0.5 size-5" />
    </InputGroup>
  )
}

export interface Choice {
  value: string
  label?: string
  count?: number
}

const trigger =
  "h-7 min-w-0 max-w-52 gap-1.5 rounded-md px-2 py-0 text-xs data-[size=sm]:h-7 [&_svg:not([class*='size-'])]:size-3.5"
const item = "py-1 text-xs"

function Item({ value, label = value, count }: Choice) {
  return (
    <SelectItem value={value} className={item}>
      <SelectItemText className="min-w-0 flex-1 truncate">
        {label}
      </SelectItemText>
      {count !== undefined && (
        <span className="text-faint-foreground tabular-nums">
          {formatCount(count)}
        </span>
      )}
    </SelectItem>
  )
}

/** What is chosen stays in the list even with no rows now: otherwise it could not be cleared. */
const withChosen = (choices: readonly Choice[], chosen: readonly string[]) => [
  ...choices,
  ...chosen
    .filter((value) => !choices.some((choice) => choice.value === value))
    .map((value) => ({ value, count: 0 })),
]

/** Picks several values, or none, which means all. */
export function PickMany({
  label,
  all,
  many,
  choices,
  value,
  onChange,
}: {
  label: string
  all: string
  /** The word for two or more: `types`. */
  many: string
  choices: readonly Choice[]
  value: readonly string[]
  onChange: (value: string[]) => void
}) {
  return (
    <Select<string, true>
      multiple
      value={[...value]}
      onValueChange={(next) => onChange(next ?? [])}
    >
      <SelectTrigger aria-label={label} size="sm" className={trigger}>
        <SelectValue placeholder={all}>
          {value.length > 1 ? `${value.length} ${many}` : value[0]}
        </SelectValue>
      </SelectTrigger>
      <SelectContent className="min-w-48">
        {withChosen(choices, value).map((choice) => (
          <Item key={choice.value} {...choice} />
        ))}
      </SelectContent>
    </Select>
  )
}

const ALL = ""

/** Picks one value or, with `all`, none of them. */
export function PickOne({
  label,
  all,
  choices,
  value,
  onChange,
}: {
  label: string
  all?: string
  choices: readonly Choice[]
  value: string | null
  onChange: (value: string | null) => void
}) {
  const none = all === undefined ? [] : [{ value: ALL, label: all }]
  const shown: Choice[] = [
    ...none,
    ...withChosen(choices, value === null ? [] : [value]),
  ]
  return (
    <Select<string>
      value={value ?? ALL}
      onValueChange={(next) => onChange(next === ALL ? null : next)}
      items={shown.map((c) => ({ value: c.value, label: c.label ?? c.value }))}
    >
      <SelectTrigger aria-label={label} size="sm" className={trigger} />
      <SelectContent className="min-w-48">
        {shown.map((choice) => (
          <Item key={choice.value} {...choice} />
        ))}
      </SelectContent>
    </Select>
  )
}

/** The top of a list: its filters, how many rows are left, and the pause. */
export function Toolbar({
  shown,
  total,
  since,
  isFiltered,
  onClear,
  pause,
  children,
}: {
  shown: number
  total: number
  /** The time of the oldest row, in a list that does not have them all. */
  since: number | null
  isFiltered: boolean
  onClear: () => void
  pause?: { isPaused: boolean; waiting: number; toggle: () => void }
  children: React.ReactNode
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5">
      {children}
      {isFiltered && (
        <Button variant="ghost" size="xs" onClick={onClear}>
          <IconFilter />
          Clear the filters
        </Button>
      )}
      <div className="ml-auto flex items-center gap-2">
        <p
          className="text-[11px] text-faint-foreground tabular-nums"
          title={
            since === null
              ? undefined
              : "There are older rows that are not in this list."
          }
        >
          {isFiltered && `${formatCount(shown)} of `}
          {formatMany(total, "row", "rows")}
          {since !== null && `, since ${formatWhen(since)}`}
        </p>
        {pause && (
          <Button
            variant={pause.isPaused ? "default" : "outline"}
            size="xs"
            aria-pressed={pause.isPaused}
            onClick={pause.toggle}
          >
            {pause.isPaused ? <IconPlayerPlay /> : <IconPlayerPause />}
            {pause.isPaused
              ? pause.waiting
                ? `Resume, ${formatCount(pause.waiting)} waiting`
                : "Resume"
              : "Pause"}
          </Button>
        )}
      </div>
    </div>
  )
}
