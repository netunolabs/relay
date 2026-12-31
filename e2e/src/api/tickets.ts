import { type Ticket, ticketError } from "@netunolabs/relay-client"
import { createTicketHandler, type Relay } from "@netunolabs/relay-server"
import type { Access } from "./access.ts"
import type { Store } from "./store.ts"

/** The newest editor version this API has published. */
const EDITOR = 2

export interface Desk {
  access: Access
  store: Store
  relay: Relay
}

export interface TicketAsk {
  room: string
  /** Who the tab thinks is signed in. */
  person: string
  session: string
}

const bearer = /^Bearer (.+)$/

/** `POST /ticket`, with the session in `authorization` and `{ room, person }` in the body. */
export const ticketHandler = ({ access, store, relay }: Desk) =>
  createTicketHandler({
    ...{ relay, editorVersion: EDITOR, kicks: "rooms" },
    authenticate: async ({ headers }) => {
      const sent = headers.get("authorization") ?? ""
      const [, session = ""] = bearer.exec(sent) ?? []
      const who = await access.who(session)
      return who && { ...who, session }
    },
    note: ({ session }, room) => access.note(session, room),
    now: () => access.now(),
    levelOf: async ({ person }, room) => {
      const level = await access.levelOf(person, room)
      return (await store.deletedAt(room)) === null ? level : null
    },
  })

/** The other side of the route: what a screen does to enter a room. */
export const requestTicket = (
  api: string,
  { room, person, session }: TicketAsk,
  signal?: AbortSignal,
): Promise<Response> =>
  fetch(`${api}/ticket`, {
    method: "POST",
    headers: { authorization: `Bearer ${session}` },
    body: JSON.stringify({ room, person }),
    ...(signal ? { signal } : {}),
  })

export async function askTicket(
  ...ask: Parameters<typeof requestTicket>
): Promise<Ticket> {
  const res = await requestTicket(...ask)
  if (!res.ok) throw await ticketError(res)
  return (await res.json()) as Ticket
}
