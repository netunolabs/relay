import { isObject, jsonChars } from "./json.ts"
import { isAgent, isName, isPerson, MAX_NAME } from "./names.ts"
import { CLOCK_SKEW_MS, isPast } from "./times.ts"
import { type Here, type Level, MAX_STATE_CHARS } from "./wire.ts"

export const SHOWN_MS = { usual: 30_000, min: 1_000, max: 3_600_000 }

/** The API shows an agent in the room, without a connection. Calling again updates and renews it. */
export interface PresenceCall {
  actor: string
  /** The person the agent acts for. */
  by: string
  name: string
  /** When the API read the permission. */
  iat: number
  /** Counted from now. Zero takes the agent out of the room. */
  ttlMs: number
  level?: Level
  /** The keys join the ones it already showed, and `null` deletes one. */
  presence?: Record<string, unknown>
  /** The conversation it is typing in, or null. */
  typing?: string | null
}

/** Who is in the room now: each connection, and each agent that the API shows. */
export interface PeopleState {
  people: Here[]
}

const isShownMs = (v: unknown): v is number =>
  v === 0 ||
  (Number.isInteger(v) &&
    (v as number) >= SHOWN_MS.min &&
    (v as number) <= SHOWN_MS.max)

const isLevel = (v: unknown): v is Level => v === "read" || v === "write"

export function presenceOf(body: Record<string, unknown>): PresenceCall | null {
  const {
    actor,
    by,
    name,
    iat,
    ttlMs = SHOWN_MS.usual,
    level,
    presence,
    typing,
  } = body
  if (!isAgent(actor) || !isPerson(by)) return null
  if (typeof name !== "string" || name.length > MAX_NAME) return null
  if (!isPast(iat, CLOCK_SKEW_MS) || !isShownMs(ttlMs)) return null
  if (level !== undefined && !isLevel(level)) return null
  if (presence !== undefined && !isPresence(presence)) return null
  if (typing !== undefined && typing !== null && !isName(typing)) return null
  return {
    ...{ actor, by, name, iat, ttlMs },
    ...(level === undefined ? {} : { level }),
    ...(presence === undefined ? {} : { presence }),
    ...(typing === undefined ? {} : { typing }),
  }
}

/** What fits in someone's presence. */
export const isPresence = (v: unknown): v is Record<string, unknown> =>
  isObject(v) && jsonChars(v) <= MAX_STATE_CHARS
