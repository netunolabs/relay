import { once } from "node:events"
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"
import type { Mode } from "@netunolabs/relay/config"
import {
  type Level,
  type Message,
  Relay,
  type RelayHandler,
  sessionOf,
  type TicketKey,
} from "@netunolabs/relay-server"
import { toNode } from "@netunolabs/relay-server/node"
import type { Access } from "./access.ts"
import { adminOf } from "./admin.ts"
import { Cast } from "./agent.ts"
import { agentsOnly, callbacks } from "./callbacks.ts"
import { type Faults, through } from "./faults.ts"
import { MemoryAccess } from "./memory-access.ts"
import { createMemoryStore } from "./memory-store.ts"
import { MemoryTree } from "./memory-tree.ts"
import type { Meter } from "./meter.ts"
import { refuse } from "./refuse.ts"
import { type Route, routeOf } from "./routes.ts"
import { Runs } from "./runs.ts"
import type { Store } from "./store.ts"
import { ticketHandler } from "./tickets.ts"
import { type Tree, type TreeNode, workspaceRoom } from "./tree.ts"

export interface ApiOptions {
  relayUrl: string
  /** Who keeps its rooms. Default: this API. */
  mode?: Mode
  /** Signs the tickets. The relay only has the public part. */
  key: TicketKey
  /** Signs what the API asks the relay. */
  secret: string
  /** Checks what the relay asks the API. */
  callbackSecret: string
  /** For whoever drives it through `/admin`. Without it, the route does not exist. */
  adminSecret?: string
  version?: string
  /** Without a database, everything stays in memory. */
  store?: Store
  access?: Access
  tree?: Tree
  meter?: Meter
}

// More than the usual 60 s of a proxy: whoever closes first drops the request on its way.
const KEEP_ALIVE_MS = 75_000
/** The most the relay returns of a conversation at a time. */
const HISTORY = 200

/** An API that follows the contract of the relay: the example of the other side. */
export class Api {
  readonly access: Access
  readonly store: Store
  readonly tree: Tree
  readonly meter: Meter | undefined
  readonly relay: Relay
  readonly cast = new Cast()
  readonly runs: Runs
  readonly faults: Faults = new Map()
  private readonly mode: Mode
  private readonly version: string
  private readonly server: Server
  private readonly callback: RelayHandler
  private readonly ticket: RelayHandler
  private readonly admin: RelayHandler

  constructor(options: ApiOptions) {
    const { relayUrl: url, key, secret, callbackSecret, adminSecret } = options
    this.access = options.access ?? new MemoryAccess()
    this.store = options.store ?? createMemoryStore()
    this.tree = options.tree ?? new MemoryTree()
    this.meter = options.meter
    this.version = options.version ?? "local"
    this.relay = new Relay({ url, key, secret, callbackSecret })
    this.mode = options.mode ?? "api"
    this.runs = new Runs(
      this.isKeeper
        ? undefined
        : async ({ turn, room, conversation }) => {
            const { answering } = await this.relay
              .room(room)
              .conversation(conversation)
              .getState()
            return answering.some(({ id }) => id === turn)
          },
    )
    const asked = this.isKeeper ? callbacks(this) : agentsOnly(this)
    this.callback = this.relay.handler(asked)
    this.ticket = ticketHandler(this)
    this.admin = adminOf(this, adminSecret)
    this.server = createServer(
      { keepAliveTimeout: KEEP_ALIVE_MS },
      (req, res) => void this.attend(req, res),
    )
  }

  /** Whether the rooms are kept in this database. */
  private get isKeeper(): boolean {
    return this.mode === "api"
  }

  async listen(port = 0, host = "127.0.0.1"): Promise<this> {
    this.server.listen(port, host)
    await once(this.server, "listening")
    return this
  }

  get url(): string {
    const { port } = this.server.address() as AddressInfo
    return `http://127.0.0.1:${port}`
  }

  /** Stops accepting, and waits for the open requests until the deadline. */
  async close(graceMs = 0) {
    const cut = setTimeout(() => this.server.closeAllConnections(), graceMs)
    // An idle connection would hold the end for the whole keep-alive.
    this.server.keepAliveTimeout = 1
    await new Promise((done) => this.server.close(done))
    clearTimeout(cut)
  }

  /** Changes what someone may do in a room. Whoever is in it asks for another ticket and comes back. */
  async allow(who: string, room: string, level: Level | null) {
    await this.access.set(who, room, level)
    // After the commit: whoever read the old level has a ticket with an earlier time than this.
    const at = await this.access.now()
    await this.relay.kick({ who: [who], rooms: [room], at })
  }

  /** Ends a session: only its tabs leave. */
  async signOut(session: string) {
    const known = await this.access.who(session)
    await this.access.signOut(session)
    const at = await this.access.now()
    const who = [sessionOf(session)]
    if (!this.isKeeper) {
      // Only the relay knows the rooms, and a session does not say whose it is.
      if (known) await this.relay.kick({ who, at, person: known.person })
      return
    }
    const rooms = await this.access.roomsOf(session)
    if (rooms.length) await this.relay.kick({ who, rooms, at })
  }

  /** The conversation before a `seq`, from whoever keeps it. */
  history(
    room: string,
    conversation: string,
    before?: number,
  ): Promise<Message[]> {
    if (this.isKeeper)
      return this.store.getMessages(room, conversation, { before })
    const more = before === undefined ? {} : { before }
    const kept = this.relay.room(room).conversation(conversation)
    return kept.getMessages({ max: HISTORY, ...more })
  }

  /**
   * Deletes the room and everything in it. Here first: what the room still delivers hears that
   * it was deleted.
   */
  async erase(room: string) {
    await this.store.deleteRoom(room)
    this.runs.stopIn(room)
    // The stored time is from before the commit, and until then the API still gave out tickets.
    await this.relay.room(room).delete({ at: await this.access.now() })
  }

  async eraseDoc(room: string) {
    await this.store.deleteDoc(room)
    await this.relay.room(room).deleteDoc()
  }

  async eraseConversation(room: string, conversation: string) {
    await this.store.deleteConversation(room, conversation)
    this.runs.stopIn(room, conversation)
    await this.relay.room(room).conversation(conversation).delete()
  }

  /** Picks the agents that every message of a person calls in a conversation. */
  async setConversationAgents(
    room: string,
    conversation: string,
    agents: string[],
  ) {
    if (this.isKeeper)
      await this.store.setConversationAgents(room, conversation, agents)
    await this.relay.room(room).conversation(conversation).setAgents(agents)
  }

  async addNode(workspace: string, node: TreeNode) {
    if (await this.tree.add(workspace, node)) await this.treeChanged(workspace)
  }

  async renameNode(workspace: string, id: string, name: string) {
    if (await this.tree.rename(workspace, id, name))
      await this.treeChanged(workspace)
  }

  // The event does not say what changed: each screen reads again, with its own level. If it is
  // lost, the screen sees the change when it comes back.
  private async treeChanged(workspace: string) {
    const event = { type: "tree-changed" }
    await this.relay
      .room(workspaceRoom(workspace))
      .broadcast(event)
      .catch((e) => console.error(e))
  }

  private async attend(req: IncomingMessage, res: ServerResponse) {
    const began = performance.now()
    const closed = new Promise<void>((done) => res.once("close", done))
    const route = routeOf(req)
    let isCounted = false
    const count = (status: number) => {
      if (!route || isCounted) return
      isCounted = true
      this.meter?.answered(route, status, performance.now() - began)
    }
    const answer = toNode(async (request) => {
      const response = await this.handle(route, request)
      // A fault of a test: the request was carried out, and the connection drops with no answer.
      if (!response) res.destroy()
      // The answer of an agent takes as long as it wants: only its start is measured.
      else if (route === "turn") count(response.status)
      return response ?? new Response()
    })
    await answer(req, res)
    await closed
    count(res.headersSent ? res.statusCode : 0)
  }

  private async handle(
    route: Route | null,
    request: Request,
  ): Promise<Response | null> {
    if (route)
      return through(this.faults, route, request.signal, () =>
        route === "ticket" ? this.ticket(request) : this.callback(request),
      )
    const { version, mode } = this
    const at = `${request.method} ${new URL(request.url).pathname}`
    if (at === "GET /healthz") return Response.json({ ok: true, version, mode })
    if (at === "POST /admin") return this.admin(request)
    return refuse("not_found")
  }
}
