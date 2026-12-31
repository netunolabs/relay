import { isObject } from "./json.ts"
import { isName } from "./names.ts"
import type { Here, Level } from "./wire.ts"

/** What an app publishes about itself. The relay carries it without understanding it. */
export type PresenceState = Record<string, unknown>

/** A tab in the room, or an agent that the app shows in it. The id changes each time it comes back. */
export interface Connection<P = PresenceState> {
  id: string
  level: Level
  presence: P
  /** The conversation it is typing in. */
  typing: string | null
  /** The person it acts for, when it is an agent: it can work for more than one. */
  by?: string
}

/** A person or an agent, with everything they have open in the room. */
export interface Person<P = PresenceState> {
  /** `user:…` or `agent:…` */
  id: string
  name: string
  /** The person it acts for, when it is an agent. */
  by?: string
  connections: readonly Connection<P>[]
}

/** A connection, and whose it is. */
export interface Present<P = PresenceState> {
  person: Omit<Person, "connections">
  connection: Connection<P>
}

// Another tab can publish any JSON, also from a future version of the client.
export function presentOf(here: Here): Present {
  const { id, actor, name, level, state, kit } = here
  const by = here.by === undefined ? {} : { by: here.by }
  const typing = isObject(kit) ? kit.typing : null
  return {
    person: { id: actor, name, ...by },
    connection: {
      ...{ id, level, presence: isObject(state) ? state : {} },
      ...{ typing: isName(typing) ? typing : null, ...by },
    },
  }
}

/** The connections of each one, together, in the order each one appears. The last name counts. */
export function peopleOf<P>(present: Iterable<Present<P>>): Person<P>[] {
  const byId = new Map<string, Person<P>>()
  for (const { person, connection } of present) {
    const known = byId.get(person.id)
    const connections = [...(known?.connections ?? []), connection]
    byId.set(person.id, { ...person, connections })
  }
  return [...byId.values()]
}
