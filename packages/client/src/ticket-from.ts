import type { TicketSource } from "./options.ts"
import { type Ticket, ticketError } from "./socket.ts"

/**
 * Asks for the ticket at the route where your app has `createTicketHandler`, for whoever the tab
 * thinks is signed in. `init` goes in the `fetch`.
 */
export function ticketFrom(
  url: string | URL,
  person: string,
  init: RequestInit = {},
): TicketSource & { readonly person: string } {
  const headers = new Headers(init.headers)
  headers.set("content-type", "application/json")
  const ticket: TicketSource = async ({ room, signal }) => {
    const body = JSON.stringify({ room, person })
    const ask = { ...init, method: "POST", headers, signal, body }
    const res = await fetch(url, ask)
    if (!res.ok) throw await ticketError(res)
    return (await res.json()) as Ticket
  }
  return Object.assign(ticket, { person })
}
