export const MAX_TICKET_MS = 120_000
export const CLOCK_SKEW_MS = 5_000

/** How long the room remembers a kick: the life of the longest ticket. */
export const KICK_HOLD_MS = MAX_TICKET_MS + CLOCK_SKEW_MS

export const CALL_MS = 60_000

/** How long the room waits for the API to answer `state`, `sync` and `snapshot`. */
export const ANSWER_MS = 15_000

/** A time in seconds would never count, and one in the future would lock the person out. */
export const isPast = (at: unknown, ahead = CALL_MS): at is number =>
  Number.isInteger(at) &&
  (at as number) > 1e12 &&
  (at as number) <= Date.now() + ahead
