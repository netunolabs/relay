import {
  type Block,
  type ConversationState,
  conversationBlock,
  type HistoryAnswer,
  isName,
  type Message,
  type MessageCall,
  type Part,
} from "@netunolabs/relay-contract"
import { need } from "./error.ts"
import type { ServerRoom } from "./room.ts"
import type { Permit, Written } from "./writes.ts"

export type NewMessage = Permit & {
  /**
   * Unique in the conversation. Repeated by the same actor, it is the same message: give one of your
   * own to be able to send again after an error.
   */
  id?: string
  /** The agents it asks. */
  to?: string[]
} & ({ text: string; parts?: undefined } | { parts: Part[]; text?: undefined })

/** A conversation of a room, seen from the server. */
export class ServerConversation {
  readonly name: string
  private readonly room: ServerRoom
  private readonly block: Block

  /** @internal The room's `conversation` gives it. */
  constructor(room: ServerRoom, name: string) {
    need(isName(name), `not a conversation name: ${name}`)
    this.room = room
    this.name = name
    this.block = conversationBlock(name)
  }

  /**
   * A message from a person, an agent or the app itself (`system:<id>`): with `by` if it calls an agent,
   * and without it if it only informs. Works in an empty room.
   */
  async post(message: NewMessage): Promise<Written & { id: string }> {
    const { actor, by, iat, to = [], text, parts } = message
    const { id = crypto.randomUUID() } = message
    const call: MessageCall = {
      ...{ conversation: this.name, id, actor, iat, to },
      ...(by === undefined ? {} : { by }),
      parts: parts ?? [{ type: "text", text }],
    }
    return { id, ...(await this.room.ask<Written>("message", call)) }
  }

  /** The last messages and the answers in progress, now. */
  getState(): Promise<ConversationState> {
    return this.room.ask("state", { block: this.block })
  }

  /**
   * The messages before a `seq`, or the last ones: 50, or up to 200 with `max`. Only in `embedded`: the
   * others are `disabled`, and in `api` your database has them.
   */
  async getMessages({
    before,
    max,
  }: {
    before?: number
    max?: number
  } = {}): Promise<Message[]> {
    const call = { conversation: this.name, before, max }
    const { messages } = await this.room.ask<HistoryAnswer>("history", call)
    return messages
  }

  /**
   * Who every message from a person calls here. In `api` mode, save it in the database first: a cold
   * room reads it from `state`. In `embedded`, the relay does it.
   */
  async setAgents(agents: string[]): Promise<void> {
    await this.room.ask("agents", { conversation: this.name, agents })
  }

  /**
   * Deletes the conversation, and the room goes on. In `api` mode, delete it in the database first. In
   * `embedded`, the relay does it.
   */
  async delete(): Promise<void> {
    await this.room.ask("erase", { block: this.block })
  }
}
