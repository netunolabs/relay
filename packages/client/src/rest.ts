/** How long until an interval has passed. A clock that goes back does not make it grow. */
export const restOf = (since: number, gapMs: number): number =>
  Math.min(Math.max(0, since + gapMs - Date.now()), gapMs)
