export const SUBPROTOCOL = "realtime.v1"

// The room answers the ping without waking: both texts are exact.
export const PING = "ping"
export const PONG = "pong"

// The room sends `mark:<code>`, and the client sends it back as it came: the proof that it reads.
export const MARK = "mark:"

export type Level = "read" | "write"

/**
 * Why a connection closed. The browser does not see the status of a refused upgrade, so the reason
 * arrives here. The list is closed.
 */
export const Close = {
  /** A malformed frame: sending it again would end the same way. */
  bad_message: 4400,
  /** The ticket was refused, expired or spent, or the connection is old: ask for another. */
  bad_ticket: 4401,
  /** Kicked, or the room was deleted: another ticket says what changed. */
  kicked: 4403,
  /** The origin cannot enter, or a read-only person tried to write. */
  forbidden: 4405,
  /** It stopped answering: come back. */
  stale: 4408,
  /** A frame, or the presence, larger than what is accepted. */
  too_big: 4413,
  /** This app speaks a version that the relay does not serve. */
  outdated: 4426,
  /** Too many connections, attempts or messages, or too much volume: wait. */
  limited: 4429,
  /** The relay config lacks something. The reason is the name of the variable. */
  misconfigured: 4500,
  /** The room did not answer: try again. */
  unavailable: 4503,
} as const

export type CloseCode = keyof typeof Close

const NAMES = new Map(
  Object.entries(Close).map(([name, code]) => [code, name as CloseCode]),
)

/** The name of a close code, if the relay is who closed. */
export const closeOf = (code: number): CloseCode | null =>
  NAMES.get(code as (typeof Close)[CloseCode]) ?? null

export const MAX_STATE_CHARS = 4_000
export const MAX_KIT_CHARS = 1_000

/** A connection in the room. Two tabs of the same person are two. */
export interface Here {
  id: string
  actor: string
  by?: string
  name: string
  level: Level
  /** What the app publishes. The relay carries it without understanding it. */
  state: unknown
  /** What the client publishes: where the cursor is, and which conversation someone is typing in. */
  kit: unknown
}

/** The first frame that a connection gets. */
export interface InitFrame {
  t: "init"
  me: string
  level: Level
  people: Here[]
}

/** What changed since the previous frame. Applying the same one twice changes nothing. */
export interface PeopleFrame {
  t: "people"
  set: Here[]
  gone: string[]
}

/** What the connection publishes about itself. `null` deletes, and what is absent stays as it is. */
export interface HereFrame {
  t: "here"
  state?: unknown
  kit?: unknown
}
