import * as React from "react"

import type { Numbered } from "../state/rows.ts"
import {
  type Anchor,
  anchorOf,
  endOf,
  indexAfter,
  indexFrom,
  isAtEnd,
  ROW_PX,
  topAt,
  topToShow,
  windowOf,
} from "./window.ts"

export interface TailOptions {
  rows: readonly Numbered[]
  selected: number | null
  onSelect: (n: number | null) => void
  /** How much of the list the sticky header covers, in px. */
  headPx: number
}

/** Scrolls a list that grows at the end. At the end it follows. Scrolled up or with an open row, it stays in place. */
export function useTail({ rows, selected, onSelect, headPx }: TailOptions) {
  const box = React.useRef<HTMLDivElement>(null)
  const [sight, setSight] = React.useState({ top: 0, height: 0 })
  const [isFollowing, setFollowing] = React.useState(true)
  const anchor = React.useRef<Anchor | null>(null)
  const shown = React.useRef<number | null>(null)

  const look = React.useCallback(() => {
    const { scrollTop: top = 0, clientHeight = 0 } = box.current ?? {}
    return { top, height: Math.max(0, clientHeight - headPx) }
  }, [headPx])

  const keep = React.useCallback((next: Anchor | null) => {
    anchor.current = next
    setFollowing(next === null)
  }, [])

  const onScroll = React.useCallback(() => {
    const now = look()
    keep(isAtEnd(now, rows.length) ? null : anchorOf(rows, now.top))
    setSight(now)
  }, [look, keep, rows])

  const scrollTo = React.useCallback(
    (top: number) => {
      if (box.current) box.current.scrollTop = top
      setSight(look())
    },
    [look],
  )

  React.useLayoutEffect(() => {
    if (!box.current) return
    const observer = new ResizeObserver(() => setSight(look()))
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [look])

  // The height counts too: a detail that opens below shrinks the list of someone at the end.
  React.useLayoutEffect(() => {
    const to = anchor.current
      ? topAt(rows, anchor.current)
      : endOf(rows.length, sight.height)
    if (Math.abs(look().top - to) >= 1) scrollTo(to)
  }, [rows, sight.height, look, scrollTo])

  // A detail that opens below shrinks the list, and must not cover the row that opened it.
  const seen = React.useRef(0)
  React.useLayoutEffect(() => {
    const [before, { height }] = [seen.current, sight]
    seen.current = height
    if (selected === null || height >= before) return
    const index = indexFrom(rows, selected)
    const { top } = look()
    if (rows[index]?.n !== selected) return
    if (topToShow(index, { top, height: before }) !== top) return
    const to = topToShow(index, { top, height })
    keep(anchorOf(rows, to))
    scrollTo(to)
  }, [rows, selected, sight, look, keep, scrollTo])

  // A row that comes open in the URL shows up in the middle of the list, once it is known.
  React.useLayoutEffect(() => {
    if (selected === null || shown.current === selected || !sight.height) return
    const index = indexFrom(rows, selected)
    if (rows[index]?.n !== selected) return
    shown.current = selected
    const top = Math.max(0, index * ROW_PX - sight.height / 2)
    keep(anchorOf(rows, top))
    scrollTo(top)
  }, [rows, selected, sight.height, keep, scrollTo])

  const select = React.useCallback(
    (index: number) => {
      const row = rows[index]
      if (!row) return
      shown.current = row.n
      const top = topToShow(index, look())
      keep(anchorOf(rows, top))
      scrollTo(top)
      onSelect(row.n)
    },
    [rows, look, keep, scrollTo, onSelect],
  )

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === "Escape" && selected !== null) {
      event.stopPropagation()
      return onSelect(null)
    }
    const first = isFollowing
      ? rows.length
      : indexFrom(rows, anchor.current?.n ?? 0) - 1
    const from = selected === null ? first : indexFrom(rows, selected)
    const to = indexAfter(event.key, from, rows.length, look().height)
    if (to === null) return
    event.preventDefault()
    select(to)
  }

  const follow = () => {
    keep(null)
    scrollTo(endOf(rows.length, look().height))
  }

  return {
    ...{ box, follow, select, onScroll, onKeyDown },
    isAway: !isFollowing && !isAtEnd(sight, rows.length),
    window: windowOf(sight, rows.length),
  }
}
