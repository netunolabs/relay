import { isId, isLoopback, type Level } from "@netunolabs/relay-contract"
import type { TicketSource } from "./options.ts"
import { type Ticket, ticketError } from "./socket.ts"

/** The tickets of whoever is in this tab. `person` says who that is. */
export type DevTicket = TicketSource & { readonly person: string }

export interface DevTicketOptions {
  /** Up to 64 letters, numbers, `_` or `-`. Default: each tab is a person. */
  user?: string
  /** The name other people see. */
  name?: string
  /** `read` shows the screen of a read-only person. Default: `write`. */
  level?: Level
}

const KEY = "realtime:dev-user"
// Many: with few, two tabs would pick the same name on the first try.
const NAMES = [
  ...["Amalthea", "Ariel", "Atlas", "Belinda", "Bianca", "Calypso", "Callisto"],
  ...["Charon", "Despina", "Dione", "Elara", "Europa", "Phoebe", "Galatea"],
  ...["Ganymede", "Helene", "Hydra", "Juliet", "Larissa", "Leda", "Mimas"],
  ...["Miranda", "Nereid", "Oberon", "Pandora", "Prometheus", "Proteus"],
  ...["Rosalind", "Telesto", "Umbriel"],
]

let known: string | undefined

function newUser(): string {
  const name = NAMES[Math.floor(Math.random() * NAMES.length)]
  return `${name}-${Math.random().toString(36).slice(2, 8)}`
}

/** Who this tab is. Reloading the page brings back the same person. */
function userHere(): string {
  try {
    known = sessionStorage.getItem(KEY) ?? known ?? newUser()
    sessionStorage.setItem(KEY, known)
  } catch {
    // Outside the browser, and in those that block `sessionStorage`, memory is enough.
    known ??= newUser()
  }
  return known
}

function assertHere(address: string, what: string) {
  if (URL.canParse(address) && isLoopback(new URL(address))) return
  throw new Error(
    `devTicket only works with \`relay start\` on this computer, and ${what} is ${address}. When live, get the ticket from your API`,
  )
}

/** The tickets of `relay start`, for an app that has no API yet. */
export function devTicket(
  url: string,
  options: DevTicketOptions = {},
): DevTicket {
  assertHere(url, "the relay URL")
  // The door refuses pages from outside, and the URL written in the app is deployed with it.
  const { location } = globalThis as { location?: Location }
  if (location) assertHere(location.href, "the URL of this page")

  const { level } = options
  const user = options.user ?? userHere()
  const name = options.name ?? options.user ?? user.split("-")[0]
  if (!isId(user))
    throw new Error(
      `\`user\` must have up to 64 letters, numbers, _ or -, not "${user}"`,
    )
  const door = new URL("/_dev/ticket", url)
  const ticket: TicketSource = async ({ room, signal }) => {
    const res = await fetch(door, {
      ...{ method: "POST", signal },
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ room, user, name, level }),
    })
    if (res.ok) return (await res.json()) as Ticket
    const said = await res
      .clone()
      .json()
      .catch(() => null)
    // The room would try again forever, without saying what is wrong with the request.
    if (said?.message) console.error(`relay: ${said.message}`)
    throw await ticketError(res)
  }
  return Object.assign(ticket, { person: `user:${user}` })
}
