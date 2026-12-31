import type { Kick, KickEverywhere } from "@netunolabs/relay-contract"
import type { TicketKey } from "@netunolabs/relay-contract/ticket"
import { Caller } from "./caller.ts"
import { need } from "./error.ts"
import { handlerOf, type RelayHandler, type RelayHandlers } from "./handler.ts"
import { kickOut } from "./kick.ts"
import { ServerRoom } from "./room.ts"
import { type Ticket, type TicketAsk, ticketOf } from "./ticket.ts"

export interface RelayOptions {
  /** The URL of the relay, which is also the audience of the tickets. */
  url: string
  /**
   * Where the calls to the relay go, if your server reaches it at another address, as from inside a
   * container. Default: `url`.
   */
  callUrl?: string | undefined
  /** The private key that signs the tickets, with the `kid` that the relay knows. */
  key: TicketKey
  /** Signs what the app asks of the relay. A server that only issues tickets does not need it. */
  secret?: string | undefined
  /**
   * Checks what the relay asks of the app: only `handler` needs it. During a swap, both of them,
   * separated by a comma.
   */
  callbackSecret?: string | undefined
}

function originOf(name: "url" | "callUrl", url: string): string {
  const isWeb = URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)
  need(isWeb, `\`${name}\` is not the URL of the relay: ${url}`)
  return new URL(url).origin
}

/** Talks to the relay on behalf of the app, and answers what it asks. */
export class Relay {
  private readonly origin: string
  private readonly key: TicketKey
  private readonly callbackSecret: string | undefined
  private readonly caller: Caller | null

  constructor(options: RelayOptions) {
    const { url, callUrl, key, secret, callbackSecret } = options
    // Empty is not absent: it is an environment variable that someone forgot to fill in.
    for (const name of ["url", "callUrl", "secret", "callbackSecret"] as const)
      need(options[name] !== "", `\`${name}\` is empty`)
    this.origin = originOf("url", url)
    const called = callUrl ? originOf("callUrl", callUrl) : this.origin
    need(
      !!key.kid && !!key.d,
      "the ticket key must be the private one, with its `kid`",
    )
    this.key = key
    this.callbackSecret = callbackSecret
    this.caller = secret ? new Caller(called, secret) : null
  }

  /** The ticket of one connection. */
  createTicket(ask: TicketAsk): Promise<Ticket> {
    return ticketOf(ask, this.key, this.origin)
  }

  /**
   * A room, to act in it with the same words as the page. Makes no request, and throws if the name is
   * invalid or if `secret` is missing.
   */
  room(id: string): ServerRoom {
    return new ServerRoom(id, this.signer())
  }

  /**
   * Closes whoever entered with a permission read up to `at`, in database time. Retries for minutes,
   * or until `signal`, and throws with the rooms it missed.
   */
  async kick(
    who: Kick | KickEverywhere,
    { signal }: { signal?: AbortSignal | undefined } = {},
  ): Promise<void> {
    await kickOut(this.signer(), who, signal)
  }

  /**
   * Answers what the relay asks of the app, mounted under any prefix. It needs the request as it
   * arrived: the whole path, and the body still unread.
   */
  handler(handlers: RelayHandlers): RelayHandler {
    const { callbackSecret } = this
    need(!!callbackSecret, "`handler` needs `callbackSecret`, in `new Relay()`")
    return handlerOf(callbackSecret, handlers)
  }

  private signer(): Caller {
    need(!!this.caller, "calling the relay needs `secret`, in `new Relay()`")
    return this.caller
  }
}
