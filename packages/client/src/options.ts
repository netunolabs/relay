import type { AppPresence } from "./app-types.ts"
import type { Ticket } from "./socket.ts"
import type { Vault } from "./vault.ts"

/** Asks your API for a ticket. If it fails, it throws a `TicketError`. */
export interface TicketSource {
  (ask: { room: string; signal: AbortSignal }): Promise<Ticket>
  /** Whose tickets these are, `user:…`. `ticketFrom` and `devTicket` already bring it. */
  readonly person?: string
}

export interface RelayClientOptions {
  ticket: TicketSource
  /**
   * Who the tab thinks is signed in: it names the local copies. Default: the one `ticket` brings.
   */
  person?: string
  /** How long a room waits to close after the last component leaves. */
  graceMs?: number
}

export function personOf({ person, ticket }: RelayClientOptions): string {
  const known = person ?? ticket.person
  if (known) return known
  throw new Error("`person` is missing: this `ticket` does not say whose it is")
}

export interface RoomOptions {
  /** What this tab shares on entering, until it shares something else. */
  initialPresence?: AppPresence
}

/** What a room uses from whoever opened it. */
export interface RoomHost {
  readonly options: RelayClientOptions
  readonly person: string
  /** @internal */
  readonly vault: Vault
  /** @internal */
  readonly graceMs: number
  /** @internal Keeps the room open until the caller releases it. */
  hold(room: string): () => void
}
