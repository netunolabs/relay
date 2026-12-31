import { once } from "node:events"
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"
import { buffer } from "node:stream/consumers"
import {
  agentsOf,
  CALL_STATUS,
  type CallRefusal,
  conversationOf,
  type EditCall,
  editOf,
  eventOf,
  fromBase64,
  type Here,
  type HistoryAnswer,
  type HistoryCall,
  historyOf,
  type Identity,
  isBlock,
  isEditor,
  isName,
  isPast,
  isRoom,
  type Kick,
  type KickEverywhere,
  MAX_TICKET_MS,
  type Message,
  type MessageCall,
  messageCallOf,
  namesOf,
  type PresenceCall,
  parseKick,
  presenceOf,
  toBase64,
} from "@netunolabs/relay-contract"
import { MAX_CALL_BYTES, readCall } from "@netunolabs/relay-contract/calls"
import { type KeyPair, newKey } from "@netunolabs/relay-contract/keys"
import { verifyTicket } from "@netunolabs/relay-contract/ticket"
import { onTestFinished, vi } from "vitest"
import * as Y from "yjs"
import { Relay, type RelayOptions } from "../src/index.ts"

export const SECRET = "from-the-api-to-the-relay"
export const CALLBACK_SECRET = "from-the-relay-to-the-api"
export const ROOM = "wiki:acme:42"

export const KEY: KeyPair = await newKey("k1")
const JWKS = JSON.stringify({ keys: [KEY.publicJwk] })

type Body = Record<string, unknown>
type Said = CallRefusal | object

/** A room that checks everything as the real one does, and keeps little. */
export class FakeRoom {
  readonly events: unknown[] = []
  readonly messages: MessageCall[] = []
  readonly edits: EditCall[] = []
  readonly erased: unknown[] = []
  readonly resumed: unknown[] = []
  readonly shown: PresenceCall[] = []
  /** The agents that each conversation always calls. */
  readonly agents = new Map<string, string[]>()
  /** Who it says is inside. */
  readonly people: Here[] = []
  /** What each conversation already has saved, in order. */
  readonly logs = new Map<string, Message[]>()
  readonly doc = new Y.Doc()
  /** Who owns each clientID. */
  readonly owners = new Map<number, string>()
  editor = 0
  seq = 0
  private readonly used = new Set<string>()
  private readonly kicks = new Map<string, number>()
  private readonly done = new Map<string, number>()

  kick(who: string[], at: number) {
    for (const name of who)
      this.kicks.set(name, Math.max(at, this.kicks.get(name) ?? 0))
  }

  // The same rule as in the Worker's `gate.ts`: a tie counts as kicked.
  isKicked(who: Identity, iat: number): boolean {
    return [...namesOf(who), "*"].some(
      (name) => (this.kicks.get(name) ?? 0) >= iat,
    )
  }

  isUsed(id: string): boolean {
    const used = this.used.has(id)
    this.used.add(id)
    return used
  }

  private stale(
    call: MessageCall | EditCall | PresenceCall,
  ): CallRefusal | null {
    if (call.iat < Date.now() - MAX_TICKET_MS) return "expired"
    const who = { sub: call.actor, ...(call.by ? { by: call.by } : {}) }
    return this.isKicked(who, call.iat) ? "revoked" : null
  }

  private write(id: string, work: () => void): object {
    const seq = this.done.get(id)
    if (seq !== undefined) return { seq, repeated: true }
    work()
    this.done.set(id, ++this.seq)
    return { seq: this.seq }
  }

  act(action: string, body: Body): Said {
    if (action === "event") {
      const event = eventOf(body)
      if (!event) return "bad_request"
      this.events.push(event)
      return { ok: true }
    }
    if (action === "message") {
      const call = messageCallOf(body)
      if (!call) return "bad_request"
      return (
        this.stale(call) ?? this.write(call.id, () => this.messages.push(call))
      )
    }
    if (action === "presence") {
      const call = presenceOf(body)
      if (!call) return "bad_request"
      const stale = call.ttlMs ? this.stale(call) : null
      if (!stale) this.shown.push(call)
      return stale ?? { ok: true }
    }
    if (action === "people") return { people: this.people }
    if (action === "history") {
      const call = historyOf(body)
      return call ? this.pageOf(call) : "bad_request"
    }
    if (action === "edit") return this.edit(editOf(body))
    if (action === "editor") {
      if (!isEditor(body.editor)) return "bad_request"
      this.editor = body.editor
      return { editor: body.editor }
    }
    if (action === "agents") {
      const agents = agentsOf(body.agents)
      if (!isName(body.conversation) || !agents) return "bad_request"
      this.agents.set(body.conversation, agents)
      return { agents }
    }
    const { block, at } = body
    if (block !== undefined && !isBlock(block)) return "bad_request"
    if (action === "resume") {
      this.resumed.push(block ?? "everything")
      return { ok: true }
    }
    if (action === "erase") {
      if (block === undefined && !isPast(at)) return "bad_request"
      this.erased.push(block ?? at)
      return { closed: 0 }
    }
    if (action !== "state" || !block) return "not_found"
    const { seq, editor } = this
    if (conversationOf(block) !== null)
      return { seq, messages: [], answering: [] }
    const data = toBase64(Y.encodeStateAsUpdate(this.doc))
    return { seq, editor, data, text: {} }
  }

  private pageOf({
    conversation,
    before = Infinity,
    max,
  }: HistoryCall): HistoryAnswer {
    const log = this.logs.get(conversation) ?? []
    return { messages: log.filter(({ seq }) => seq < before).slice(-max) }
  }

  private edit(call: EditCall | null): Said {
    if (!call) return "bad_request"
    const stale = this.stale(call)
    if (stale) return stale
    const update = fromBase64(call.update)
    const writers = new Set(
      Y.decodeUpdate(update).structs.map((s) => s.id.client),
    )
    for (const client of writers)
      if ((this.owners.get(client) ?? call.actor) !== call.actor)
        return "conflict"
    return this.write(call.op, () => {
      for (const client of writers) this.owners.set(client, call.actor)
      Y.applyUpdate(this.doc, update)
      this.edits.push(call)
    })
  }
}

/** Answers in place of the room. If it returns nothing, the connection drops. */
type Answer = (
  body: Body,
  res: ServerResponse,
) => { status: number; body: unknown } | undefined

export const refusal = (code: CallRefusal, more: object = {}) => ({
  status: CALL_STATUS[code],
  body: { code, ...more },
})

/** The relay, on the side that the API calls: only what the contract allows gets in. */
export class FakeRelay {
  readonly calls: { path: string; body: Body }[] = []
  /** What to answer to the next calls, before going back to normal. */
  readonly next: Answer[] = []
  /** The actions that the room does, but whose next answer gets lost. */
  readonly lost = new Set<string>()
  private readonly rooms = new Map<string, FakeRoom>()
  /** The rooms that each person or agent entered. */
  private readonly places = new Map<string, Set<string>>()
  private readonly server = createServer(
    (req, res) => void this.serve(req, res),
  )

  static async open(): Promise<FakeRelay> {
    const fake = new FakeRelay()
    fake.server.listen(0, "127.0.0.1")
    await once(fake.server, "listening")
    onTestFinished(() => {
      fake.server.close()
      fake.server.closeAllConnections()
    })
    return fake
  }

  get url(): string {
    const { port } = this.server.address() as AddressInfo
    return `http://127.0.0.1:${port}`
  }

  /** The SDK of an app that uses this relay. */
  client(change: Partial<RelayOptions> = {}): Relay {
    return new Relay({
      ...{ url: this.url, key: KEY.privateJwk },
      ...{ secret: SECRET, callbackSecret: CALLBACK_SECRET, ...change },
    })
  }

  get paths(): string[] {
    return this.calls.map((c) => c.path)
  }

  room(name = ROOM): FakeRoom {
    const room = this.rooms.get(name) ?? new FakeRoom()
    this.rooms.set(name, room)
    return room
  }

  /** Someone knocks on the door with a ticket. */
  async knock(ticket: string, name = ROOM): Promise<string> {
    const claims = await verifyTicket(ticket, JWKS, this.url)
    if (!claims || claims.room !== name) return "bad_ticket"
    const room = this.room(name)
    if (room.isKicked(claims, claims.iat)) return "kicked"
    if (room.isUsed(claims.jti)) return "bad_ticket"
    for (const who of [claims.sub, claims.by ?? claims.sub])
      this.places.set(who, new Set(this.places.get(who)).add(name))
    return "entered"
  }

  // A session is found through its person.
  private placesOf({ who, person }: KickEverywhere): string[] {
    const names = person === undefined ? who : [...who, person]
    return names.flatMap((name) => [...(this.places.get(name) ?? [])])
  }

  private kick(kick: Kick | KickEverywhere): object {
    const rooms = new Set(kick.rooms ?? this.placesOf(kick))
    for (const name of rooms) this.room(name).kick(kick.who, kick.at)
    return { rooms: rooms.size, closed: 0 }
  }

  private async serve(req: IncomingMessage, res: ServerResponse) {
    const url = `${this.url}${req.url}`
    const headers = Object.entries(req.headers).map(
      ([k, v]): [string, string] => [k, String(v)],
    )
    const { method = "" } = req
    const init = { method, headers, body: await buffer(req) }
    const { status, body } =
      (await this.answer(new Request(url, init), res)) ?? {}
    if (status === undefined) return res.destroy()
    res.writeHead(status, { "content-type": "application/json" })
    res.end(typeof body === "string" ? body : JSON.stringify(body))
  }

  private async answer(request: Request, res: ServerResponse) {
    if (request.method !== "POST") return refusal("bad_method")
    const call = await readCall(SECRET, request, MAX_CALL_BYTES.room)
    if (call.refused) return refusal(call.refused)
    const path = new URL(request.url).pathname.replace("/internal/", "")
    const body = JSON.parse(call.body) as Body
    this.calls.push({ path, body })
    const scripted = this.next.shift()
    if (scripted) return scripted(body, res)
    const said = this.act(path, body)
    if (this.lost.delete(path.split("/").at(-1) ?? "")) return
    return typeof said === "string"
      ? refusal(said)
      : { status: 200, body: said }
  }

  private act(path: string, body: Body): Said {
    if (path === "kick") {
      const kick = parseKick(body)
      return kick ? this.kick(kick) : "bad_request"
    }
    const [, name = "", action = ""] = path.split("/").map(decodeURIComponent)
    if (!isRoom(name)) return "not_found"
    return this.room(name).act(action, body)
  }
}

/** The error that a call fails with. */
export const errorOf = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error("it did not fail")
    },
    ({ code, status, failed }) => ({ code, status, failed }),
  )

/** Lets what is real go by while the clock is a fake one. */
export const tick = () =>
  new Promise<false>((done) => setImmediate(() => done(false)))

/** Calls a relay that fails, without waiting for the pauses between the tries. */
export async function hurried<T>(call: () => Promise<T>): Promise<T> {
  const fetched = vi.spyOn(globalThis, "fetch")
  vi.useFakeTimers({ toFake: ["setTimeout"] })
  try {
    const said = call()
    const isDone = said.then(() => true)
    while (!(await Promise.race([isDone, tick()]))) {
      const tries = fetched.mock.settledResults
      // The deadlines of a request on its way are on this clock too.
      if (tries.every(({ type }) => type !== "incomplete"))
        await vi.advanceTimersByTimeAsync(1_000)
    }
    return await said
  } finally {
    vi.useRealTimers()
    fetched.mockRestore()
  }
}
