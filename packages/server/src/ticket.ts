import {
  CLOCK_SKEW_MS,
  isAgent,
  isEditor,
  isId,
  isPast,
  isPerson,
  isRoom,
  type Level,
  MAX_NAME,
} from "@netunolabs/relay-contract"
import { signTicket, type TicketKey } from "@netunolabs/relay-contract/ticket"
import { need, RelayError } from "./error.ts"

const TICKET_MS = 60_000

/**
 * An agent enters for someone, and a `kick` of that person reaches it. A person without `session`
 * escapes only a `kick` of a session.
 */
export type Entrant =
  | { person: string; session?: string; agent?: undefined; by?: undefined }
  | { agent: string; by: string; person?: undefined; session?: undefined }

export type TicketAsk = Entrant & {
  room: string
  level: Level
  /** The name that presence shows. */
  name: string
  /** The database time, taken before the permission is read: whoever loses it midway does not enter. */
  iat: number
  /** The highest editor version that exists: without it, what the browser says counts. */
  editorVersion?: number
}

/** What the screen needs to enter. Valid for a single connection, until `expiresAt`. */
export interface Ticket {
  ticket: string
  url: string
  room: string
  level: Level
  expiresAt: number
}

function subjectOf({ person, session, agent, by }: Entrant) {
  if (agent === undefined) {
    need(isPerson(person), "`person` must be `user:<id>`")
    if (session === undefined) return { sub: person }
    need(
      isId(session),
      "`session` must be the id of the session, not its token",
    )
    return { sub: person, sid: session }
  }
  need(
    isAgent(agent) && isPerson(by),
    "`agent` must be `agent:<id>`, with a `by`",
  )
  need(
    !person && !session,
    "a ticket is for a person or for an agent, not both",
  )
  return { sub: agent, by }
}

export async function ticketOf(
  ask: TicketAsk,
  key: TicketKey,
  origin: string,
): Promise<Ticket> {
  const { room, level, name, iat, editorVersion: editor } = ask
  const subject = subjectOf(ask)
  need(isRoom(room), `not a room name: ${room}`)
  need(
    level === "read" || level === "write",
    "`level` must be `read` or `write`",
  )
  need(
    typeof name === "string" && name.length <= MAX_NAME,
    "`name` can have up to 200 characters",
  )
  need(isPast(iat, CLOCK_SKEW_MS), "`iat` must be a recent time, in ms")
  need(
    editor === undefined || isEditor(editor),
    "`editorVersion` must be a version",
  )
  const exp = iat + TICKET_MS
  if (exp <= Date.now())
    throw new RelayError(
      "expired",
      "the permission was read too long ago: read it again",
    )
  const known = editor === undefined ? {} : { editor }
  const id = { jti: crypto.randomUUID(), ...subject, name }
  const claims = { ...id, room, level, ...known, iat, exp }
  return {
    ticket: await signTicket(claims, key, origin),
    url: origin.replace(/^http/, "ws"),
    room,
    level,
    expiresAt: exp,
  }
}
