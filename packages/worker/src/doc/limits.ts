import { MAX_PIECES } from "./change.ts"

const MINUTE = 60_000

/** The limits of a page. Each room has its own, so that a test does not wait for hours. */
export interface Limits {
  /** The largest state that takes new text. An edit that also deletes gets 10% of slack. */
  stateBytes: number
  /** How many live pieces, with the same slack: each one takes about 500 bytes in memory. */
  items: number
  /** The largest state the room opens, and the largest one that only deleting can reach. */
  openBytes: number
  openItems: number
  /**
   * Field names, counting the ones that were emptied: Yjs keeps all of them, and goes through
   * them for each field it writes.
   */
  names: number
  /** New clientIDs, per person and per day: each one stays in the document forever. */
  clientsPerDay: number
  /**
   * When to redo the local snapshot: the age of the oldest entry outside it, or what those
   * entries add up to.
   */
  compactMs: number
  compactBytes: number
  compactSteps: number
  /** How long without a change closes a version. */
  quietMs: number
  /** The database size from which the room deletes what the API already has. */
  pruneAboveBytes: number
  pruneRows: number
  /** With more than this outside the API's snapshot, the room does not go cold. */
  coolBytes: number
  /** How long an agent that edited through the API shows in the presence. */
  guestMs: number
  /** How long someone waits for another person's characters that the room lost in a crash. */
  lostMs: number
}

export const LIMITS: Limits = {
  stateBytes: 3_000_000,
  items: MAX_PIECES,
  openBytes: 4_000_000,
  openItems: 200_000,
  names: 1_000,
  clientsPerDay: 1_000,
  compactMs: MINUTE,
  compactBytes: 1_000_000,
  compactSteps: 10_000_000,
  quietMs: 10 * MINUTE,
  pruneAboveBytes: 64_000_000,
  pruneRows: 10_000,
  coolBytes: 8_000_000,
  guestMs: 10_000,
  lostMs: MINUTE,
}

/** On a full page, replacing a character still makes it grow a little. */
const SLACK = 1.1

export interface Ceiling {
  bytes: number
  items: number
}

/** How far an edit can take the page. */
export function ceilingFor(
  limits: Limits,
  writes: boolean,
  erases: boolean,
): Ceiling {
  const { stateBytes, items, openBytes, openItems } = limits
  if (!writes) return { bytes: openBytes, items: openItems }
  const slack = erases ? SLACK : 1
  return { bytes: slack * stateBytes, items: slack * items }
}
