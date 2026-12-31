import * as React from "react"
import type { Filters, Place } from "../state/address.ts"
import { useAddress } from "../state/address.ts"
import type { Numbered } from "../state/rows.ts"
import type { Listed } from "../state/session.ts"
import { usePause } from "../timeline/pause.ts"

const CLEAR: Partial<Filters> = {
  ...{ q: "", types: [], person: null, line: null, way: null, level: null },
}

/** A live list filtered by the URL, with the pause. It holds `max` rows. */
export function useList<T extends Numbered & { at: number }>(
  listed: Listed<T>,
  matches: (place: Place, row: T) => boolean,
  max: number,
) {
  const { place, adjust } = useAddress()
  const pause = usePause(listed.rows)
  const { room, q, types, person, line, way, level, open } = place
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening a row does not filter the list again.
  const sift = React.useCallback(
    (rows: readonly T[]) => rows.filter((row) => matches(place, row)),
    [room, q, types, person, line, way, level, matches],
  )
  const rows = React.useMemo(() => sift(pause.rows), [sift, pause.rows])
  const last = pause.rows.at(-1)?.n ?? 0
  const waiting = pause.isPaused
    ? sift(listed.rows.filter(({ n }) => n > last)).length
    : 0
  const isFiltered = Boolean(
    q || types.length || person || line || way || level,
  )
  const isCut = listed.hasMore || listed.rows.length >= max
  const since = (isCut && pause.rows[0]?.at) || null
  const select = React.useCallback(
    (n: number | null) => adjust({ open: n }),
    [adjust],
  )
  return {
    /** The ones that pass the filter. */
    rows,
    /** Every row, before the filter: the choices come from them. */
    all: pause.rows,
    opened: open,
    select,
    /** The time of the oldest row, if there are older ones that the list does not have. */
    since,
    bar: {
      since,
      shown: rows.length,
      isFiltered,
      onClear: () => adjust(CLEAR),
      pause: { isPaused: pause.isPaused, waiting, toggle: pause.toggle },
    },
  }
}
