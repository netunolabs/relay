import { jsonChars } from "./json.ts"
import { isWho } from "./names.ts"

export const MAX_EVENT_CHARS = 8_000
const MAX_TO = 100

/** An event that is not kept. Whoever is not in the room never hears of it. */
export interface RoomEvent {
  event: unknown
  /** Only for these. Without it, for everyone. */
  to?: string[]
}

/** One connection tells the others. Only a writer can send. */
export interface EventFrame extends RoomEvent {
  t: "event"
}

/** What reaches each connection. The sender does not get its own. */
export interface HeardFrame {
  t: "event"
  event: unknown
  /** The id of the connection that sent it, or null if it was the API. */
  from: string | null
}

export function eventOf(body: Record<string, unknown>): RoomEvent | null {
  const { event, to } = body
  if (jsonChars(event) > MAX_EVENT_CHARS) return null
  if (to === undefined) return { event }
  const some = Array.isArray(to) && to.length > 0 && to.length <= MAX_TO
  return some && to.every(isWho) ? { event, to } : null
}
