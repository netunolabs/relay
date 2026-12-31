import type { CallRow, FrameRow, LogRow } from "../api/protocol.ts"
import type { Place } from "../state/address.ts"

const has = (q: string, ...said: (string | null | undefined)[]): boolean => {
  const sought = q.trim().toLowerCase()
  return !sought || said.some((text) => text?.toLowerCase().includes(sought))
}

const isOne = (types: readonly string[], type: string): boolean =>
  !types.length || types.includes(type)

const isSame = (asked: string | null, v: string | null): boolean =>
  asked === null || asked === v

export const frameMatches = (place: Place, row: FrameRow): boolean =>
  isSame(place.room, row.room) &&
  isSame(place.person, row.person) &&
  isSame(place.line, row.line) &&
  isSame(place.way, row.way) &&
  isOne(place.types, row.type) &&
  has(place.q, row.about, row.type, row.name, row.person, row.room)

/** A call that the room could not use, for any reason. */
export const isFailed = ({ status, failure }: CallRow): boolean =>
  failure !== null || (status !== null && status >= 400)

/** The name that filters a call: the route, or who it was for. */
export const routeOf = ({ route, leg }: CallRow): string => route || leg

export const FAILED = "failed"

export const callMatches = (place: Place, row: CallRow): boolean =>
  isSame(place.room, row.room) &&
  (place.level !== FAILED || isFailed(row)) &&
  isOne(place.types, routeOf(row)) &&
  has(place.q, row.address, row.route, row.room, row.failure, row.provoked)

export const eventOf = ({ ev }: LogRow): string => ev ?? "text"

export const logMatches = (place: Place, row: LogRow): boolean =>
  isSame(place.level, row.level) &&
  isOne(place.types, eventOf(row)) &&
  has(place.q, row.message, row.ev, row.room)

/** How many rows each value has, in alphabetical order. */
export function tally<T>(
  rows: readonly T[],
  pick: (row: T) => string | null,
): { value: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const value = pick(row)
    if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => a.value.localeCompare(b.value))
}
