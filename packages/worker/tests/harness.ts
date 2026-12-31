import { runInDurableObject } from "cloudflare:test"
import { exports, env as untyped } from "cloudflare:workers"
import {
  type Block,
  type BlockState,
  batchOf,
  CALL_STATUS,
  conversationBlock,
  DOC,
  fromBase64,
  type Here,
  isAgent,
  isBlock,
  judge,
  type LogEntry,
  MARK,
  type Message,
  type Part,
  type SavedMessage,
  type SnapshotCall,
  SUBPROTOCOL,
  type SyncAnswer,
  type SyncBatch,
  snapshotOf,
  toBase64Url,
} from "@netunolabs/relay-contract"
import {
  MAX_CALL_BYTES,
  readCall,
  signedHeaders,
} from "@netunolabs/relay-contract/calls"
import { type Claims, signTicket } from "@netunolabs/relay-contract/ticket"
import { configOf } from "../src/config.ts"
import type { Env } from "../src/env.ts"
import type { RoomLimits } from "../src/limits.ts"
import type { Author, Log } from "../src/room/log.ts"
import { Meter } from "../src/room/meter.ts"
import type { Outbox } from "../src/room/outbox.ts"
import { stubOf as stubIn } from "../src/rooms.ts"

/** What `vitest.config.ts` always gives. `CALLBACK_URL`, only in api mode. */
type Given =
  | ("PUBLIC_URL" | "CALLBACK_URL" | "VERSION" | "METRICS")
  | ("TICKET_PUBLIC_KEYS" | "INTERNAL_SECRET" | "CALLBACK_SECRET")

export const env = untyped as unknown as Env &
  Required<Pick<Env, Given>> & {
    TEST_PRIVATE_KEY: string
    TEST_SEED: string
    TEST_SEEDS: string
  }
export const worker = (
  exports as unknown as { default: { fetch: typeof fetch } }
).default

const HOST = "https://relay.test"

/** Every room that the tests of this file have created. */
export const born = new Set<string>()
const bear = (name: string) => {
  born.add(name)
  return name
}
/** A room of an app that uses the relay. */
export const room = () => bear(`chat:${crypto.randomUUID()}`)
/** One that checks a deploy: it is gone soon, and is kept next to itself in any mode. */
export const testRoom = () => bear(`test:${crypto.randomUUID()}`)
export const wiki = () => bear(`wiki:acme:${crypto.randomUUID()}`)

/** The conversation that the tabs here enter. */
export const CHAT = "chat"
export const CHAT_BLOCK = conversationBlock(CHAT)

export const stubOf = (name: string) => stubIn(env, env.ROOM, name)
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function until<T>(
  read: () => T | Promise<T>,
  what = "condition",
  ms = 15_000,
): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await wait(10)
  }
}

export const textPartsOf = (text: string): Part[] => [{ type: "text", text }]

export const saidIn = ({ parts }: Pick<Message, "parts">): string =>
  parts.map((p) => (p.type === "text" ? p.text : `[${p.name}]`)).join("")

export const savedOf = (entry: LogEntry | undefined): SavedMessage =>
  JSON.parse(new TextDecoder().decode(fromBase64(entry?.data ?? "")))

const keyOf = (room: string, block: string) => `${room} ${block}`

/** The API of an app that uses the relay, in memory, with the failures that the test asks for. */
export class FakeApi {
  sync: "ok" | "down" | "drop-ack" | "reject" = "ok"
  state: "ok" | "down" = "ok"
  delayMs = 0
  /** Answers in place of the sync, when the test wants an invalid answer. */
  answer: (() => Response) | null = null
  /** Serves in place of this class, by the end of the path: `turn`, `snapshot`, `sync`. */
  readonly on = new Map<
    string,
    (body: string, request: Request) => Response | Promise<Response>
  >()
  readonly snapshots = new Map<string, SnapshotCall>()
  readonly entries = new Map<string, LogEntry[]>()
  /** The blocks that the rooms asked for, in order. */
  readonly asked: { room: string; block: Block }[] = []
  readonly batches: {
    room: string
    block: Block
    from: number
    to: number
    outcome: string
  }[] = []

  /** What it has of a block. Without saying which, the only one the room delivered. */
  log(room: string, block?: Block): LogEntry[] {
    if (block) return this.entries.get(keyOf(room, block)) ?? []
    const all = [...this.entries.keys()].filter((k) => k.startsWith(`${room} `))
    if (all.length > 1) throw new Error(`which block? ${all.join(", ")}`)
    return this.entries.get(all[0] ?? "") ?? []
  }

  texts(room: string, block?: Block): string[] {
    return this.log(room, block).map((e) => saidIn(savedOf(e)))
  }

  /** Puts in the API what it would already have of a block. */
  fill(room: string, block: Block, entries: LogEntry[]) {
    this.entries.set(keyOf(room, block), entries)
  }

  async handle(request: Request): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url)
    if (this.delayMs) await wait(this.delayMs)
    const call = await readCall(
      env.CALLBACK_SECRET,
      request,
      MAX_CALL_BYTES.api,
    )
    if (call.refused)
      return Response.json(
        { code: call.refused },
        { status: CALL_STATUS[call.refused] },
      )
    const action = pathname.split("/").at(-1) ?? ""
    const own = this.on.get(action)
    if (own) return own(call.body, request)
    if (action === "state") {
      const block = searchParams.get("block")
      if (!isBlock(block)) return new Response("", { status: 400 })
      const name = decodeURIComponent(pathname.split("/").at(-2) ?? "")
      this.asked.push({ room: name, block })
      if (this.state === "down") return new Response("", { status: 503 })
      return Response.json(this.stateOf(name, block))
    }
    if (action === "snapshot") return this.keep(call.body)
    if (this.answer) return this.answer()
    const batch = batchOf(call.body)
    if (!batch) return new Response("", { status: 400 })
    const { room, block, from, to } = batch
    const answer = this.apply(batch)
    const outcome = answer?.outcome ?? "down"
    this.batches.push({ room, block, from, to, outcome })
    return answer ? Response.json(answer) : new Response("", { status: 503 })
  }

  /** Keeps a snapshot, as every API must do. */
  keep(body: string): Response {
    const snapshot = snapshotOf(body)
    if (!snapshot) return new Response("", { status: 400 })
    const { room, upto } = snapshot
    // The snapshot counts entries that have not arrived here yet.
    if (upto > this.log(room, DOC).length)
      return new Response("", { status: 409 })
    if (upto >= (this.snapshots.get(room)?.upto ?? 0))
      this.snapshots.set(room, snapshot)
    return Response.json({ outcome: "stored" })
  }

  private stateOf(room: string, block: Block): BlockState {
    const log = this.log(room, block)
    const saved = block === DOC ? this.snapshots.get(room) : undefined
    const { upto = 0, data = "", editor = 0 } = saved ?? {}
    return {
      last: log.length,
      snapshot: saved ? { upto, data, editor } : null,
      entries: log.filter((e) => e.seq > upto),
      clients: log.flatMap((e) =>
        (e.binds ?? []).map((c): [number, string] => [c, e.actor]),
      ),
    }
  }

  private apply(batch: SyncBatch): SyncAnswer | null {
    if (this.sync === "down") return null
    if (this.sync === "reject") return { outcome: "diverged", last: 0 }
    const log = this.log(batch.room, batch.block)
    const answer = judge(batch, log.length, (seq) => log[seq - 1])
    if (answer.outcome !== "stored") return answer
    const fresh = batch.entries.filter((e) => e.seq > log.length)
    this.fill(batch.room, batch.block, [...log, ...fresh])
    return this.sync === "drop-ack" ? null : answer
  }
}

/** Swaps the API of every room for a fake one. */
export function mockApi(): FakeApi {
  const api = new FakeApi()
  route((request) => api.handle(request))
  return api
}

function route(answer: (request: Request) => Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init)
    return request.url.startsWith("https://api.test/internal/relay/")
      ? answer(request)
      : new Response("", { status: 404 })
  }) as typeof fetch
}

export async function ticket(
  name: string,
  actor: string,
  extra: Partial<Claims> = {},
): Promise<string> {
  const iat = Date.now()
  const claims: Claims = {
    jti: crypto.randomUUID(),
    sub: actor,
    ...(isAgent(actor) ? { by: "user:ana" } : { sid: "s1" }),
    name: actor,
    room: name,
    level: "write",
    iat,
    exp: iat + 60_000,
    ...extra,
  }
  return signTicket(claims, JSON.parse(env.TEST_PRIVATE_KEY), env.PUBLIC_URL)
}

/** Without `jose`, which refuses to sign an invalid time: a forger does not use it. */
export async function rawTicket(
  claims: object,
  header: object = {},
  privateJwk = env.TEST_PRIVATE_KEY,
): Promise<string> {
  const enc = new TextEncoder()
  const part = (o: object) => toBase64Url(enc.encode(JSON.stringify(o)))
  const full = {
    alg: "Ed25519",
    typ: "realtime-ticket+jwt",
    kid: "k1",
    ...header,
  }
  const text = `${part(full)}.${part({ aud: env.PUBLIC_URL, ...claims })}`
  const key = await crypto.subtle.importKey(
    "jwk",
    JSON.parse(privateJwk),
    { name: "Ed25519" },
    false,
    ["sign"],
  )
  const signature = await crypto.subtle.sign("Ed25519", key, enc.encode(text))
  return `${text}.${toBase64Url(new Uint8Array(signature))}`
}

export async function dial(
  name: string,
  token: string,
  origin: string | null = "https://app.test",
  query = "",
): Promise<WebSocket> {
  const url = `${HOST}/rooms/${encodeURIComponent(name)}${query}`
  const res = await worker.fetch(url, {
    headers: {
      upgrade: "websocket",
      "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
      ...(origin ? { origin } : {}),
    },
  })
  if (!res.webSocket) throw new Error(`no socket: ${res.status}`)
  return res.webSocket
}

export interface Closed {
  code: number
  reason: string
}

/** How the door answered: the close, or nothing if the person got in. */
export async function refusal(
  name: string,
  token: string,
  origin?: string | null,
): Promise<Closed | null> {
  const ws = await dial(name, token, origin)
  const { promise, resolve } = Promise.withResolvers<Closed | null>()
  ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason }))
  ws.addEventListener("message", () => resolve(null))
  ws.accept()
  return promise
}

export async function callRelay(
  path: string,
  payload: object,
): Promise<Response> {
  const url = `${HOST}/internal/${path}`
  const body = JSON.stringify(payload)
  const headers = await signedHeaders(env.INTERNAL_SECRET, "POST", url, body)
  return worker.fetch(url, { method: "POST", body, headers })
}

export const internal = (name: string, action: string, payload: object = {}) =>
  callRelay(`rooms/${encodeURIComponent(name)}/${action}`, payload)

export const kick = (name: string, who: string, at = Date.now()) =>
  callRelay("kick", { who: [who], rooms: [name], at })

/** An agent sends a message in the conversation, through the API. */
export const sayAs = (name: string, text: string, extra: object = {}) =>
  internal(name, "message", {
    conversation: CHAT,
    id: crypto.randomUUID(),
    actor: "agent:writer",
    by: "user:ana",
    iat: Date.now(),
    parts: textPartsOf(text),
    ...extra,
  })

/** What the room says of one of its blocks. */
export interface BlockInfo {
  loaded: boolean
  members: number
  seq: number
  acked: number
  pending: number
  attempts: number
  stopped: { at: number; detail: string } | null
}

export interface RoomInfo {
  bootedAt: number
  connections: number
  blocks: Record<string, BlockInfo & Record<string, unknown>>
}

export const infoOf = async (name: string): Promise<RoomInfo> =>
  (await internal(name, "info")).json()

const NO_BLOCK: BlockInfo = {
  ...{ loaded: false, members: 0, seq: 0, acked: 0, pending: 0, attempts: 0 },
  stopped: null,
}

/** What the room says of itself and of a block: its only one, or that of the conversation here. */
export async function info(
  name: string,
  block?: Block,
): Promise<RoomInfo & BlockInfo & Record<string, unknown>> {
  const all = await infoOf(name)
  const [only] = Object.values(all.blocks)
  const one = all.blocks[block ?? CHAT_BLOCK] ?? (block ? undefined : only)
  return { ...all, ...(one ?? NO_BLOCK) }
}

/** Crashes the room in the middle of what it was doing. The connections drop with it. */
export const abort = (name: string) => internal(name, "abort").catch(() => {})

export const expire = async (name: string) =>
  (await internal(name, "expire")).json() as Promise<{
    expired: boolean
    pending: number
  }>

export const inside = <T>(
  name: string,
  read: (sql: SqlStorage, state: DurableObjectState) => T,
): Promise<T> =>
  runInDurableObject(stubOf(name), (_: DurableObject, state) =>
    read(state.storage.sql, state),
  ) as Promise<T>

/** Changes a field of the live room, to avoid waiting hours for a limit. */
export const tweak = (name: string, change: object): Promise<void> =>
  runInDurableObject(
    stubOf(name),
    (o: DurableObject) => void Object.assign(o, change),
  ) as Promise<void>

/** Swaps the variables of the live room. */
export const reconfigure = (name: string, change: Partial<Env>) =>
  tweak(name, { env: { ...env, ...change } })

/** Swaps the limits of the live room, even for one that the configuration would refuse. */
export const limit = (name: string, change: Partial<RoomLimits>) => {
  const next = { ...env }
  const limits = { ...configOf(env).limits, ...change }
  Object.assign(configOf(next), { limits })
  return tweak(name, { env: next })
}

/** A pace whose clock never runs: what was spent does not come back, however slow the test is. */
export class StoppedMeter extends Meter {
  override take(person: string, bytes: number) {
    return super.take(person, bytes, 0)
  }

  override owe(person: string, bytes: number) {
    super.owe(person, bytes, 0)
  }

  override isOut(person: string) {
    return super.isOut(person, 0)
  }
}

/** What a conversation of the room keeps for itself. */
export interface ConversationInsides {
  readonly log: Log
  readonly outbox: Outbox
  /** When someone last wrote or left. */
  lastAt: number
  atomically<T>(work: () => T): T
  append(kind: string, author: Author, data: string): number
}

/** Looks inside a conversation of a live room. */
export const inConversation = <T>(
  name: string,
  run: (conversation: ConversationInsides) => T,
  conversation = CHAT,
) =>
  runInDurableObject(stubOf(name), (o: DurableObject) => {
    const { conversations } = o as unknown as {
      conversations: Map<string, ConversationInsides>
    }
    const found = conversations.get(conversation)
    if (!found) throw new Error("the conversation is not in the room")
    return run(found)
  }) as Promise<T>

/** Changes a conversation of a live room. A getter from the test stays a getter. */
export const tweakConversation = (
  name: string,
  change: object,
  conversation = CHAT,
): Promise<void> => {
  const all = Object.getOwnPropertyDescriptors(change)
  return inConversation(
    name,
    (one) => void Object.defineProperties(one, all),
    conversation,
  )
}

interface Line {
  seq: number
  actor: string
  by: string | null
  text: string
}

const lineOf = ({ seq, actor, by, parts }: Message): Line => ({
  ...{ seq, actor, by },
  text: saidIn({ parts }),
})

/** A tab open in a room, with its conversation. */
export class Peer {
  readonly frames: Record<string, unknown>[] = []
  readonly people = new Map<string, Here>()
  readonly lines: Line[] = []
  me = ""
  marks = 0
  answersMarks = true
  closed: Closed | null = null
  readonly ws: WebSocket

  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener("message", (e) => this.receive(e.data as string))
    ws.addEventListener("close", ({ code, reason }) => {
      this.closed ??= { code, reason }
    })
    ws.accept()
    ws.send("ping")
  }

  /** Returns when the room has sent what it has, or refused. */
  static async open(
    name: string,
    actor: string,
    claims: Partial<Claims> = {},
  ): Promise<Peer> {
    const token = await ticket(name, actor, claims)
    const peer = new Peer(
      await dial(name, token, undefined, `?conversation=${CHAT}`),
    )
    const heard = () => peer.frames.some((f) => f.t === "conversation")
    await until(() => peer.closed || heard(), "opened")
    return peer
  }

  say(text: string, id: string = crypto.randomUUID()) {
    this.send({ t: "post", conversation: CHAT, id, parts: textPartsOf(text) })
  }

  here(state: unknown) {
    this.send({ t: "here", state })
  }

  send(frame: object) {
    this.ws.send(JSON.stringify(frame))
  }

  get texts(): string[] {
    return this.lines.map((l) => l.text)
  }

  heard(text: string): Promise<boolean> {
    return until(() => this.texts.includes(text), `heard ${text}`)
  }

  out(): Promise<Closed> {
    return until(() => this.closed, "closed", 15_000)
  }

  private receive(data: string) {
    if (data === "pong") return
    if (data.startsWith(MARK)) {
      this.marks++
      if (this.answersMarks) this.ws.send(data)
      return
    }
    const frame = JSON.parse(data)
    this.frames.push(frame)
    if (frame.t === "init") {
      this.me = frame.me
      for (const p of frame.people) this.people.set(p.id, p)
    } else if (frame.t === "people") {
      for (const p of frame.set) this.people.set(p.id, p)
      for (const id of frame.gone) this.people.delete(id)
    } else if (frame.t === "conversation")
      this.lines.push(...(frame.messages as Message[]).map(lineOf))
    else if (frame.t === "message") this.lines.push(lineOf(frame.message))
  }
}
