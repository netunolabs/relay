import { isPerson, isRoom, isSession, isWho } from "./names.ts"
import { isPast } from "./times.ts"

export const MAX_KICK_WHO = 100
export const MAX_KICK_ROOMS = 1_000

/** A kick from these rooms. */
export interface Kick {
  who: string[]
  rooms: string[]
  at: number
  person?: undefined
}

/**
 * A kick from every room that each one entered: the relay's index knows which. With the index off, the
 * default in `api` mode, it is `disabled`.
 */
export interface KickEverywhere {
  who: string[]
  at: number
  /** `user:<id>`, the owner of the sessions in `who`: they do not say whose they are. */
  person?: string
  rooms?: undefined
}

const isList = (
  v: unknown,
  max: number,
  item: (x: unknown) => boolean,
): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= max && v.every(item)

/** `rooms` says which of the two it is. An empty list is a mistake, and does not mean every room. */
export function parseKick(
  body: Record<string, unknown>,
): Kick | KickEverywhere | null {
  const { who, rooms, at, person } = body
  if (!isList(who, MAX_KICK_WHO, isWho) || !isPast(at)) return null
  if (rooms !== undefined) {
    const fits = isList(rooms, MAX_KICK_ROOMS, isRoom) && person === undefined
    return fits ? { who, rooms, at } : null
  }
  if (who.includes("*")) return null
  if (person === undefined) return who.some(isSession) ? null : { who, at }
  return isPerson(person) ? { who, at, person } : null
}
