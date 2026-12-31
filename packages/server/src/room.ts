import {
  type Block,
  DOC,
  type DocState,
  isRoom,
  type PeopleState,
  type Person,
  type PresenceCall,
  peopleOf,
  presentOf,
  SHOWN_MS,
} from "@netunolabs/relay-contract"
import type { Caller } from "./caller.ts"
import { ServerConversation } from "./conversation.ts"
import { need } from "./error.ts"

// A repeated event would show twice, and a repeated presence would undo the next one. The rest of the
// contract can repeat.
const REPEATABLE = new Set([
  ...["state", "edit", "editor", "message", "agents"],
  ...["people", "resume", "erase", "info", "history"],
])

/** What an agent shows in the room, and until when. There is one per `actor` and `by`. */
export interface ShownAgent
  extends Pick<PresenceCall, "level" | "presence" | "typing"> {
  /** `agent:<id>` */
  actor: string
  /** The person the agent acts for. */
  by: string
  name: string
  /** The database time, taken before the permission is read: an agent that loses it midway does not show. */
  iat: number
  /** From 1 s to 1 h. Default: 30 s. */
  ttlMs?: number
}

const isShownMs = (ms: number) =>
  Number.isInteger(ms) && ms >= SHOWN_MS.min && ms <= SHOWN_MS.max

/** A room, seen from the server, with the same words as the page. */
export class ServerRoom {
  readonly id: string
  private readonly caller: Caller

  /** @internal `relay.room` gives it. */
  constructor(id: string, caller: Caller) {
    need(isRoom(id), `not a room name: ${id}`)
    this.id = id
    this.caller = caller
  }

  /** An event that is not kept, for whoever is in the room now. It is not repeated on its own. */
  async broadcast(
    event: unknown,
    { to }: { to?: string[] } = {},
  ): Promise<void> {
    await this.ask("event", { event, to })
  }

  /** A conversation of the room. Makes no request, and throws if the name is invalid. */
  conversation(name: string): ServerConversation {
    return new ServerConversation(this, name)
  }

  /**
   * Shows an agent, without a connection. Again, renews the time and joins the keys of `presence`.
   * The last to arrive counts: wait for one before sending the next.
   */
  async showAgent(agent: ShownAgent): Promise<void> {
    const { ttlMs } = agent
    // A zero would leave here as an exit, and the agent would vanish without any error.
    need(
      ttlMs === undefined || isShownMs(ttlMs),
      "`ttlMs` goes from 1 s to 1 h: to take the agent out, use `hideAgent`",
    )
    await this.ask("presence", agent)
  }

  /** Takes an agent out, without waiting for its time to end. Works for one that lost its permission too. */
  async hideAgent({
    actor,
    by,
    iat,
  }: Pick<ShownAgent, "actor" | "by" | "iat">): Promise<void> {
    // The contract asks for a name, and the room does not read it on an exit.
    const call: PresenceCall = { actor, by, iat, name: "", ttlMs: 0 }
    // A renewal makes up for a lost one. A lost exit would leave the agent there until its time ends.
    await this.ask("presence", call, true)
  }

  /**
   * Who is in the room now: one per person or agent, with the connections of each. Someone who loses the
   * network still counts for minutes.
   */
  async getPeople(): Promise<Person[]> {
    const { people } = await this.ask<PeopleState>("people")
    return peopleOf(people.map(presentOf))
  }

  /** The exact doc of now: what the database keeps is a few seconds behind. */
  getDoc(): Promise<DocState> {
    return this.ask("state", { block: DOC })
  }

  /**
   * Deletes the doc, and the room goes on. In `api` mode, delete it in the database first. In
   * `embedded`, the relay does it.
   */
  async deleteDoc(): Promise<void> {
    await this.ask("erase", { block: DOC })
  }

  /** The lowest editor version that can write in the doc. It can also go back down. */
  async setEditorVersion(editor: number): Promise<void> {
    await this.ask("editor", { editor })
  }

  /** Resumes a delivery that stopped, for the room or for one block, after someone fixed the data. */
  async resume(block?: Block): Promise<void> {
    await this.ask("resume", { block })
  }

  /**
   * Kicks everyone and deletes the room, with all in it. In `api`, delete it in the database first:
   * `at` is its time after that. In `embedded`, the relay does it.
   */
  async delete({ at }: { at: number }): Promise<void> {
    await this.ask("erase", { at })
  }

  /** An action of the room that has no method here, like `info`, to diagnose it. */
  async ask<T>(
    action: string,
    payload: object = {},
    again = REPEATABLE.has(action),
  ): Promise<T> {
    const path = `rooms/${encodeURIComponent(this.id)}/${action}`
    return this.caller.call<T>(path, payload, again)
  }
}
