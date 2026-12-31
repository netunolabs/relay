import {
  type Conversation,
  conversationIn,
  type PresenceState,
  RelayClient,
  type Room,
  type TicketSource,
} from "@netunolabs/relay-client"
import { docIn } from "@netunolabs/relay-client/doc"
import {
  type CloseCode,
  closeOf,
  type Level,
  MARK,
  SUBPROTOCOL,
} from "@netunolabs/relay-contract"
import { Relay, type TicketKey } from "@netunolabs/relay-server"
import type { RelayConfig } from "../../config.ts"
import { OpenDoc } from "./open-doc.ts"
import { phasesOf, until } from "./watch.ts"

/** A live relay, and what it takes to enter it and to command it. */
export interface Target {
  url: string
  key: TicketKey
  secret: string
  version?: string
  /** What the relay was asked for. Without it the defaults apply, and the test rooms may be closed. */
  config?: Pick<RelayConfig, "testRooms" | "limits">
}

/** The SDK for a caller that only talks to the relay: nothing calls it back. */
export const officeOf = ({ url, key, secret }: Target) =>
  new Relay({ url, key, secret })

/** A ticket that goes through no API: whoever asks for it has the key. */
export const grantFor = (
  target: Target,
  room: string,
  name: string,
  level: Level = "write",
) =>
  officeOf(target).createTicket({
    ...{ room, level, name, iat: Date.now() },
    ...{ person: `user:${name}`, session: `s-${name}` },
  })

export async function ticketFor(
  ...ask: Parameters<typeof grantFor>
): Promise<string> {
  return (await grantFor(...ask)).ticket
}

interface Knock {
  /** What to send as soon as the door opens. Without it, the one who knocks leaves. */
  frame?: object
  protocol?: string
}

type Closed = [code: CloseCode | number, reason: string]

/**
 * Knocks on the door once, without the client and without retries: why the room closed and what it
 * said, or null if it opened and no frame was sent.
 */
export async function answerTo(
  url: string,
  room: string,
  ticket: string,
  { frame, protocol = SUBPROTOCOL }: Knock = {},
): Promise<Closed | null> {
  let end: { code: number; reason: string } | "open" | undefined
  const target = `${url.replace(/^http/, "ws")}/rooms/${encodeURIComponent(room)}`
  const ws = new WebSocket(target, [protocol, ticket])
  ws.onclose = ({ code, reason }) => {
    end ??= { code, reason }
  }
  ws.onmessage = ({ data }) => {
    if (String(data).startsWith(MARK)) return
    if (JSON.parse(String(data)).t !== "init") return
    if (frame) return ws.send(JSON.stringify(frame))
    end ??= "open"
  }
  try {
    const answer = await until(() => end, "the answer of the door")
    if (answer === "open") return null
    const { code, reason } = answer
    return [closeOf(code) ?? code, reason]
  } finally {
    ws.close(1000)
  }
}

/** Only the code that the room closed with. */
export const knock = async (...ask: Parameters<typeof answerTo>) =>
  (await answerTo(...ask))?.[0] ?? null

/** A person's tab, on the same client that apps use. */
export class Guest {
  readonly person: string
  readonly name: string
  readonly client: RelayClient
  /** How many tickets this tab has asked for. */
  tickets = 0
  private readonly seen = new Map<string, string[]>()

  constructor(name: string, ticket: TicketSource) {
    this.name = name
    this.person = `user:${name}`
    this.client = new RelayClient({
      person: this.person,
      ticket: (ask) => {
        this.tickets++
        return ticket(ask)
      },
    })
  }

  /** Opens the room, without waiting for it. */
  enter(id: string, initialPresence?: PresenceState): Room {
    const handle = this.client.room(
      id,
      initialPresence ? { initialPresence } : {},
    )
    if (!this.seen.has(id)) {
      this.seen.set(id, phasesOf(handle.it))
      handle.subscribe(() => {})
    }
    return handle.it
  }

  async join(id: string, initialPresence?: PresenceState): Promise<Room> {
    const room = this.enter(id, initialPresence)
    await until(() => room.get().me.level, `${this.name} entering ${id}`)
    return room
  }

  /** What the connection to this room has shown so far. */
  phases(id: string): string[] {
    return this.seen.get(id) ?? []
  }

  /** The drops that this tab saw in this room. */
  drops(id: string): string[] {
    return this.phases(id).filter((phase) => phase.startsWith("offline"))
  }

  conversation(id: string, name = "chat"): Conversation {
    const handle = conversationIn(this.enter(id), name)
    handle.subscribe(() => {})
    return handle.it
  }

  async open(id: string, name?: string): Promise<Conversation> {
    const conversation = this.conversation(id, name)
    await until(
      () => !conversation.get().isLoading && !conversation.get().error,
      `${this.name} opening the conversation`,
    )
    return conversation
  }

  /** A field of the doc, with an editor open on it. */
  doc(id: string, { field = "default", editor = 1 } = {}): OpenDoc {
    const options = { editorVersion: editor, atoms: [] }
    return new OpenDoc(this.name, docIn(this.enter(id), options), field)
  }

  async write(
    id: string,
    options?: { field?: string; editor?: number },
  ): Promise<OpenDoc> {
    const doc = this.doc(id, options)
    await until(() => doc.isReady, `${this.name} opening the doc`)
    return doc
  }

  leave() {
    this.client.close()
  }
}
