import type { Mode } from "@netunolabs/relay/config"
import {
  conversationBlock,
  DOC,
  type Level,
  Relay,
  type RelayOptions,
} from "@netunolabs/relay-server"
import { type AdminCalls, unpacked } from "./api/admin.ts"
import type { Fault, FaultAt } from "./api/faults.ts"
import type { Kept } from "./api/store.ts"
import type { TreeNode } from "./api/tree.ts"
import { archived, type Shelf } from "./archived.ts"

export interface BackstageOptions
  extends Omit<Required<RelayOptions>, "url" | "callUrl"> {
  /** The URL of the reference API. */
  url: string
  relayUrl: string
  adminSecret: string
  /** Who keeps the rooms of this relay. Default: the API. */
  mode?: Mode
}

// More than a `kick` that retries a room that does not answer.
const DEADLINE_MS = 60_000

/**
 * The backstage of a scenario: it drives the API and the relay. It only talks over HTTP, so they
 * can be anywhere.
 */
export class Backstage {
  readonly url: string
  readonly relayUrl: string
  readonly mode: Mode
  /** When our measures start: an API that was already running has older ones. */
  readonly since = Date.now()
  readonly callbackSecret: string
  /** Talks to the relay directly, with the secrets of the API. */
  readonly relay: Relay
  /** What was kept: in the API database or, in `embedded`, in the archive of each room. */
  readonly store: Shelf & {
    doc(room: string): Promise<Kept>
    conversation(room: string, conversation: string): Promise<Kept>
  }
  private readonly adminSecret: string

  constructor(options: BackstageOptions) {
    const { url, relayUrl, adminSecret, mode = "api", ...keys } = options
    this.url = url
    this.relayUrl = relayUrl
    this.mode = mode
    this.adminSecret = adminSecret
    this.callbackSecret = keys.callbackSecret
    this.relay = new Relay({ url: relayUrl, ...keys })
    const shelf = mode === "embedded" ? archived(this.relay) : this.bank
    this.store = {
      ...shelf,
      /** The whole block: for a doc of 3 MB, several MB per read. */
      doc: (room) => shelf.block(room, DOC),
      conversation: (room, conversation) =>
        shelf.block(room, conversationBlock(conversation)),
    }
  }

  readonly access = {
    now: () => this.call("now"),
    signIn: (person: string, name = person) =>
      this.call("signIn", person, name),
    set: (who: string, room: string, level: Level | null) =>
      this.call("setLevel", who, room, level),
    levelOf: (who: string, room: string) => this.call("levelOf", who, room),
  }

  private readonly bank: Shelf = {
    block: async (room, block) =>
      unpacked(await this.call("block", room, block)),
    messages: (room, conversation, before, max) =>
      this.call("messages", room, conversation, before, max),
    goneAt: (room) => this.call("goneAt", room),
    // In the database only. With the room open, use `setConversationAgents`.
    setAgents: (room, conversation, agents) =>
      this.call("setAgents", room, conversation, agents),
    totals: (prefix) => this.call("totals", prefix),
  }

  /** The folders and pages of a workspace. Each change tells its screens. */
  readonly tree = {
    list: (workspace: string) => this.call("tree", workspace),
    add: (workspace: string, node: TreeNode) =>
      this.call("addNode", workspace, node),
    rename: (workspace: string, id: string, name: string) =>
      this.call("renameNode", workspace, id, name),
  }

  /** What is broken in the API, by route. Only the contract breaks, never these calls. */
  readonly faults = {
    set: (at: FaultAt, fault: Fault) => this.call("setFault", at, fault),
    clear: () => this.call("clearFaults"),
  }

  readonly agents = {
    /** Dictates the next word of an agent in `/dictate`. `null` ends its answer. */
    say: (agent: string, word: string | null) => this.call("say", agent, word),
    ended: (agent: string) => this.call("ended", agent),
    started: (agent: string) => this.call("started", agent),
  }

  allow(who: string, room: string, level: Level | null) {
    return this.call("allow", who, room, level)
  }

  signOut(session: string) {
    return this.call("signOut", session)
  }

  setConversationAgents(room: string, conversation: string, agents: string[]) {
    return this.call("setConversationAgents", room, conversation, agents)
  }

  erase(room: string) {
    return this.call("erase", room)
  }

  eraseDoc(room: string) {
    return this.call("eraseDoc", room)
  }

  eraseConversation(room: string, conversation: string) {
    return this.call("eraseConversation", room, conversation)
  }

  /** Forgets everything the API keeps. */
  wipe() {
    return this.call("wipe")
  }

  /** What the API measured between two times. */
  metrics(from: number, to: number) {
    return this.call("metrics", from, to)
  }

  private async call<Name extends keyof AdminCalls>(
    name: Name,
    ...args: Parameters<AdminCalls[Name]>
  ): Promise<Awaited<ReturnType<AdminCalls[Name]>>> {
    const res = await fetch(`${this.url}/admin`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.adminSecret}` },
      body: JSON.stringify({ call: name, args }),
      signal: AbortSignal.timeout(DEADLINE_MS),
    })
    const { value, message, code } = await res.json().catch(() => ({}))
    if (res.ok) return value
    throw new Error(`${name}: ${message ?? code ?? res.status}`)
  }
}
