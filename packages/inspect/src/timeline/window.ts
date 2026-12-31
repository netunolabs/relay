import type { Numbered } from "../state/rows.ts"

/** The height of each row. The window math needs all of them to be the same. */
export const ROW_PX = 28
/** How many extra rows to render on each side, so that a scroll does not show a blank. */
const SPARE = 12

/** What is visible of the list: how far it scrolled, and how much fits. */
export interface Sight {
  top: number
  height: number
}

/** Which rows to render. The end is not included. */
export function windowOf({ top, height }: Sight, count: number) {
  const from = Math.max(0, Math.floor(top / ROW_PX) - SPARE)
  const to = Math.min(count, Math.ceil((top + height) / ROW_PX) + SPARE)
  return { from: Math.min(from, to), to }
}

export const endOf = (count: number, height: number): number =>
  Math.max(0, count * ROW_PX - height)

/** Half a row of slack, for the rounding of the scroll. */
export const isAtEnd = ({ top, height }: Sight, count: number): boolean =>
  top >= endOf(count, height) - ROW_PX / 2

/** The first visible row, and how much of it already scrolled past. */
export interface Anchor {
  n: number
  past: number
}

export function anchorOf(
  rows: readonly Numbered[],
  top: number,
): Anchor | null {
  const row = rows[Math.min(Math.floor(top / ROW_PX), rows.length - 1)]
  return row ? { n: row.n, past: top % ROW_PX } : null
}

/** The index of row `n`, or of the first one after it if it left the list. */
export function indexFrom(rows: readonly Numbered[], n: number): number {
  let [low, high] = [0, rows.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((rows[middle]?.n ?? 0) < n) low = middle + 1
    else high = middle
  }
  return low
}

/** Where to scroll so that the same row stays in place after the list changes. */
export function topAt(rows: readonly Numbered[], anchor: Anchor): number {
  return indexFrom(rows, anchor.n) * ROW_PX + anchor.past
}

/** The least scroll that shows the whole row. */
export function topToShow(index: number, { top, height }: Sight): number {
  const start = index * ROW_PX
  if (start < top) return start
  return Math.max(top, start + ROW_PX - height)
}

/** Where a key leads in the list. `null` if it is not one of ours. */
export function indexAfter(
  key: string,
  index: number,
  count: number,
  height: number,
): number | null {
  const page = Math.max(1, Math.floor(height / ROW_PX) - 1)
  const steps: Record<string, number> = {
    ArrowUp: index - 1,
    ArrowDown: index + 1,
    PageUp: index - page,
    PageDown: index + page,
    Home: 0,
    End: count - 1,
  }
  const to = steps[key]
  return to === undefined || !count
    ? null
    : Math.min(Math.max(to, 0), count - 1)
}
