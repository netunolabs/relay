import { isId, isRoom } from "@netunolabs/relay-contract"
import {
  type Level,
  type Relay,
  RelayError,
  type Ticket,
} from "@netunolabs/relay-server"

/** What someone asked for, not checked yet. */
export interface Asked {
  room?: unknown
  user?: unknown
  name?: unknown
  level?: unknown
}

/** A ticket for whoever asks, or throws a `RelayError` saying what is invalid. */
export async function devTicketOf(relay: Relay, asked: Asked): Promise<Ticket> {
  const { room, user, name = user, level = "write" } = asked
  // The SDK speaks of `person`, which a caller here never writes.
  if (!isId(user))
    throw new RelayError(
      "bad_request",
      "`user` must have up to 64 letters, numbers, `_` or `-`",
    )
  if (!isRoom(room))
    throw new RelayError(
      "bad_request",
      "`room` must start with a letter or a number, and have up to 128 letters, numbers, `_`, `.`, `:` or `-`",
    )
  return relay.createTicket({
    // The SDK checks both: these types are what it expects, and not what arrived.
    ...{ room, name: name as string, level: level as Level },
    person: `user:${user}`,
    iat: Date.now(),
  })
}
