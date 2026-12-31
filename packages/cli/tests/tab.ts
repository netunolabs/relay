import {
  type Conversation,
  conversationIn,
  RelayClient,
  type Room,
  type Ticket,
  ticketError,
} from "@netunolabs/relay-client"
import { docIn } from "@netunolabs/relay-client/doc"
import type { Message } from "@netunolabs/relay-server"
import * as Y from "yjs"

export async function until<T>(
  read: () => T | Promise<T>,
  what: string,
  ms = 10_000,
): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const got = await read()
    if (got) return got
    if (Date.now() > end) throw new Error(`did not arrive in time: ${what}`)
    await new Promise((done) => setTimeout(done, 20))
  }
}

export const askTicket = (
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  fetch(`${url}/_dev/ticket`, {
    ...{ method: "POST", body: JSON.stringify(body) },
    headers: { "content-type": "application/json", ...headers },
  })

const textOf = ({ parts }: Pick<Message, "parts">): string =>
  parts.map((part) => (part.type === "text" ? part.text : "")).join("")

/** A person's tab, with the browser SDK and the development ticket. */
export class Tab {
  readonly name: string
  readonly room: Room
  private readonly client: RelayClient

  constructor(url: string, name: string, room: string) {
    this.name = name
    this.client = new RelayClient({
      person: `user:${name}`,
      ticket: async (ask) => {
        const res = await askTicket(url, { room: ask.room, user: name })
        if (!res.ok) throw await ticketError(res)
        return (await res.json()) as Ticket
      },
    })
    const handle = this.client.room(room)
    handle.subscribe(() => {})
    this.room = handle.it
  }

  async entered(): Promise<this> {
    await until(() => this.room.get().me.level, `${this.name} enters`)
    return this
  }

  get others(): string[] {
    const { people } = this.room.get()
    return people.filter(({ isMe }) => !isMe).map(({ name }) => name)
  }

  get phase(): string {
    return this.room.get().status.phase
  }

  async chat(): Promise<Chat> {
    const handle = conversationIn(this.room, "chat")
    handle.subscribe(() => {})
    const isOpen = () => !handle.it.get().isLoading
    await until(isOpen, `${this.name} opens the conversation`)
    return new Chat(handle.it)
  }

  /** Why the doc and the conversation do not open. */
  async refusals(): Promise<string[]> {
    const text = docIn(this.room, { editorVersion: 1, atoms: [] })
    text.subscribe(() => {})
    text.it.openField("default")
    const chat = conversationIn(this.room, "chat")
    chat.subscribe(() => {})
    const status = () => text.it.get().status
    await until(() => status().phase === "closed", "the doc closes")
    const { reason = "" } = status() as { reason?: string }
    return [reason, `${await until(() => chat.it.get().error, "the refusal")}`]
  }

  /** The doc of the room, open for writing. */
  async text(): Promise<Text> {
    const handle = docIn(this.room, { editorVersion: 1, atoms: [] })
    handle.subscribe(() => {})
    handle.it.openField("default")
    const isReady = () => handle.it.viewOf("default").isReady
    await until(isReady, `${this.name} opens the doc`)
    return {
      read: () => String(handle.it.get().doc?.getXmlFragment("default") ?? ""),
      write(words) {
        const block = handle.it.get().doc?.getXmlFragment("default").get(0)
        if (!(block instanceof Y.XmlElement))
          throw new Error("the doc has no paragraph")
        block.push([new Y.XmlText(words)])
      },
      saved: () =>
        until(() => handle.it.get().save === "saved", "the doc is saved"),
    }
  }

  leave() {
    this.client.close()
  }
}

/**
 * Each time a tab dropped, and each time it came back. The first retry may take almost no time, and
 * whoever looks at `phase` from time to time misses the drop.
 */
export function phasesOf(tab: Tab): string[] {
  const seen = [tab.phase]
  tab.room.subscribe(() => {
    if (tab.phase !== seen.at(-1)) seen.push(tab.phase)
  })
  return seen
}

export interface Text {
  read(): string
  write(words: string): void
  saved(): Promise<unknown>
}

export class Chat {
  readonly conversation: Conversation

  constructor(conversation: Conversation) {
    this.conversation = conversation
  }

  /** What was said, in order. */
  get said(): string[] {
    return this.conversation.get().messages.map(textOf)
  }

  /** What an agent is still saying. */
  get saying(): string {
    return this.conversation.get().answering.map(textOf).join("")
  }
}
