import { isObject, TURN_QUIET_MS } from "@netunolabs/relay-contract"

/** What a relay allows. `LIMITS` carries, in JSON, only what changes. Times are in ms. */
export interface RoomLimits {
  /** How often the doc is saved, in one entry per author, and delivered. */
  docSyncMs: number
  /** How often each conversation delivers what it has. */
  conversationSyncMs: number
  /** How often the room checks the connections and what is left to do. */
  sweepMs: number
  /** How long without a ping before a connection counts as lost. */
  staleMs: number
  /** How long presence, and an answer being written, wait to go out in a single frame. */
  frameMs: number
  /** How long a connection lives before it asks for another ticket, give or take 1/6. */
  maxAgeMs: number
  /** How many connections a person has in a room at the same time. */
  maxConnections: number
  /** How many unread bytes a person can have before the room stops sending. */
  maxOwedBytes: number
  /** How long a person has to read before they count as late. */
  readMs: number
  /** How long someone who is not reading waits for something big before hearing a no. */
  maxWaitMs: number
  /** How many messages per second a person can sustain. */
  messagesPerS: number
  /** How many bytes per second a person can sustain. */
  bytesPerS: number
  /** How many bytes the whole room writes in a day. */
  maxDayBytes: number
  /** How long an agent stays silent before the room ends its answer. */
  turnQuietMs: number
  /** How long an agent's answer lasts, in total. */
  turnMaxMs: number
}

export const DEFAULT_LIMITS: Readonly<RoomLimits> = {
  docSyncMs: 2_000,
  conversationSyncMs: 500,
  sweepMs: 60_000,
  staleMs: 150_000,
  frameMs: 50,
  maxAgeMs: 3_600_000,
  maxConnections: 20,
  maxOwedBytes: 8_000_000,
  readMs: 5_000,
  maxWaitMs: 60_000,
  messagesPerS: 60,
  bytesPerS: 100_000,
  maxDayBytes: 50_000_000,
  turnQuietMs: TURN_QUIET_MS,
  turnMaxMs: 3_600_000,
}

/** The parts of `maxAgeMs` between which the age of each connection is picked at random. */
export const AGE = { least: 5 / 6, most: 7 / 6 }

export const isPositive = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Reads `LIMITS`, as an object or JSON text. What is invalid takes the default and comes back
 * in `ignored`: the limit's name, or `LIMITS` if nothing can be read.
 */
export function limitsOf(raw: unknown): {
  limits: RoomLimits
  ignored: string[]
} {
  const limits = { ...DEFAULT_LIMITS }
  if (raw === undefined || raw === "") return { limits, ignored: [] }
  const asked = typeof raw === "string" ? parsed(raw) : raw
  if (!isObject(asked)) return { limits, ignored: ["LIMITS"] }
  const ignored: string[] = []
  for (const [name, value] of Object.entries(asked))
    if (Object.hasOwn(DEFAULT_LIMITS, name) && isPositive(value))
      limits[name as keyof RoomLimits] = value
    else ignored.push(name)
  return { limits, ignored }
}
