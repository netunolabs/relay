import {
  type Ticket,
  type TicketSource,
  ticketError,
} from "@netunolabs/relay-client"
import { useEffect, useState } from "react"

interface Whereabouts {
  isAway?: boolean
  /** In the room of the workspace: the page that this tab shows. */
  page?: string
}

declare module "@netunolabs/relay-client" {
  interface Register {
    presence: Whereabouts
    event: { type: "nudge" } | { type: "tree-changed" }
  }
}

/** The editor version that knows the callout block. Version 1 does not. */
export const EDITOR = 2

const url = new URL(location.href)
const query = url.searchParams

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[^\w-]/g, "")
    .slice(0, 60)

// The name stays in the URL: a reload brings back the same person, and their copy.
if (!plain(query.get("name") ?? "")) {
  query.set("name", `person-${Math.floor(Math.random() * 1000)}`)
  history.replaceState(null, "", url)
}

const name = query.get("name") ?? ""
const level = query.get("level") === "read" ? "read" : "write"

/** Who is in this tab, and in which workspace. All of it comes from the URL. */
export const visit = {
  name,
  person: `user:${plain(name)}`,
  level,
  workspace: plain(query.get("space") ?? "") || "dev",
  editor: Number(query.get("editor") ?? EDITOR),
}

const pageHere = () =>
  plain(new URL(location.href).searchParams.get("page") ?? "") || "dev"

/** The URL of another page, for the same person. */
export function addressOf(page: string): string {
  const to = new URL(location.href)
  to.searchParams.set("page", page)
  return to.href
}

/** The page open in this tab, and how to open another one without a reload. */
export interface Place {
  page: string
  open(page: string): void
}

export function usePlace(): Place {
  const [page, setPage] = useState(pageHere)
  useEffect(() => {
    const moved = () => setPage(pageHere())
    addEventListener("popstate", moved)
    return () => removeEventListener("popstate", moved)
  }, [])
  const open = (next: string) => {
    if (next === page) return
    history.pushState(null, "", addressOf(next))
    setPage(next)
  }
  return { page, open }
}

export const askTicket: TicketSource = async ({ room, signal }) => {
  const { person } = visit
  const ask = new URLSearchParams({ room, person, name, level })
  const res = await fetch(`/ticket?${ask}`, { signal })
  if (!res.ok) throw await ticketError(res)
  const ticket = (await res.json()) as Ticket
  if (new URL(ticket.url).hostname !== "127.0.0.1") return ticket
  // The rooms of a local relay go through this same port: a tunnel publishes only one.
  return { ...ticket, url: location.origin.replace(/^http/, "ws") }
}

const COLORS = [
  "#b3261e",
  "#0b6bcb",
  "#1e7a3c",
  "#8a4b00",
  "#7b3fb5",
  "#00696b",
]

export function colorOf(who: string): string {
  const sum = [...who].reduce((n, c) => n + (c.codePointAt(0) ?? 0), 0)
  return COLORS[sum % COLORS.length] ?? "#444444"
}
