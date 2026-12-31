import type { LineRow, PersonRow, TicketView } from "../api/protocol.ts"

/** Someone in the room: the connection that the door sees, the presence that only the room knows, or both. */
export interface Attendee {
  /** The id of the tab or, without one, the id the room gave. */
  id: string
  name: string
  actor: string | null
  /** The person an agent acts for. */
  by: string | null
  level: string | null
  ticket: TicketView | null
  line: LineRow | null
  here: PersonRow | null
}

const textOf = (v: unknown): string | null => (typeof v === "string" ? v : null)

function ofLine(line: LineRow, here: PersonRow | null): Attendee {
  const { id, person, name, ticket } = line
  const claims = ticket?.claims ?? {}
  return {
    ...{ id, ticket, line, here },
    name: here?.name || name || "no name",
    actor: here?.actor ?? person,
    by: here?.by ?? textOf(claims.by),
    level: here?.level ?? textOf(claims.level),
  }
}

function ofPresence(here: PersonRow): Attendee {
  const { id, actor, by = null, level, ticket } = here
  const name = here.name || "no name"
  return { id, name, actor, by, level, ticket, line: null, here }
}

/** Joins the tabs that the door sees with the people that the room reports. Without the room, only the tabs. */
export function attendeesOf(
  lines: readonly LineRow[],
  people: readonly PersonRow[] | null,
): Attendee[] {
  const presences = people ?? []
  const isOf = (line: LineRow) => (here: PersonRow) =>
    here.line === line.id || here.id === line.connection
  const tabs = lines.map((line) =>
    ofLine(line, presences.find(isOf(line)) ?? null),
  )
  const known = new Set(tabs.map(({ here }) => here?.id))
  // Whoever had a tab when the room answered, and has none now, dropped.
  const others = presences
    .filter(({ id, line }) => line === null && !known.has(id))
    .map(ofPresence)
  return [...tabs, ...others]
}
