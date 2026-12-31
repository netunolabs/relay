import { runInDurableObject } from "cloudflare:test"
import {
  type BlockState,
  DOC,
  type DocFrame,
  type DocState,
  fromBase64,
  type Here,
  type LogEntry,
  MARK,
  packDoc,
  packOpen,
  readDoc,
  type SnapshotCall,
  snapshotOf,
  sumOf,
  toBase64,
  toBase64Url,
} from "@netunolabs/relay-contract"
import type { Claims } from "@netunolabs/relay-contract/ticket"
import { vi } from "vitest"
import * as Y from "yjs"
import { LIMITS, type Limits } from "../src/doc/limits.ts"
import type { Page } from "../src/doc/page.ts"
import type { Unsaved } from "../src/doc/unsaved.ts"
import type { Author, Log } from "../src/room/log.ts"
import {
  type Closed,
  dial,
  expire,
  type FakeApi,
  info,
  inside,
  internal,
  stubOf,
  ticket,
  until,
} from "./harness.ts"

export { Y }

/** The field the tabs here write in. */
export const FIELD = "body"

type Json = Record<string, unknown>

export const blockOf = (doc: Y.Doc, i = 0, field = FIELD) =>
  doc.getXmlFragment(field).get(i) as Y.XmlElement
export const bodyOf = (doc: Y.Doc, field = FIELD) =>
  blockOf(doc, 0, field).get(0) as Y.XmlText

/** The fields of a document, as the sum reads them. */
export const rootsOf = (doc: Y.Doc): [string, Y.XmlFragment][] =>
  [...doc.share.keys()].map((name) => [name, doc.getXmlFragment(name)])

export const textOf = (doc: Y.Doc, field = FIELD): string =>
  doc
    .getXmlFragment(field)
    .toArray()
    .map((b) => (b as Y.XmlElement).toArray().join(""))
    .join("\n")

/** What an edit made apart adds to this document. */
export function editOn(
  base: Y.Doc,
  work: (doc: Y.Doc) => void,
  client?: number,
): Uint8Array {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(base))
  if (client) doc.clientID = client
  const before = Y.encodeStateVector(doc)
  doc.transact(() => work(doc))
  return Y.encodeStateAsUpdate(doc, before)
}

/** The first clock of each clientID that is not here yet. */
export type Clocks = Map<number, number>

const advance = (into: Clocks, from: Iterable<[number, number]>) => {
  for (const [client, clock] of from)
    into.set(client, Math.max(clock, into.get(client) ?? 0))
}
const reachOf = (update: Uint8Array): Clocks => Y.parseUpdateMeta(update).to

interface Options {
  claims?: Partial<Claims>
  /** What the tab already had in its copy. */
  state?: Uint8Array
  /** What came from the room: on coming back, the tab does not send it as its own. */
  theirs?: Clocks
  /** The clientIDs of this person, which their tabs share. */
  mine?: Set<number>
  editor?: number
  /** Without the vector in the URL: the tab asks for the doc in a frame. */
  bare?: boolean
  /** The fields that have an editor open. */
  fields?: string[]
  /** Keeps the screen it has, even when the room says the page is another. */
  stubborn?: boolean
}

/**
 * A tab with the room's doc open, in a real Yjs. Like the client, it opens the fields and starts
 * over when it differs.
 */
export class DocPeer {
  doc = new Y.Doc()
  readonly people = new Map<string, Here>()
  readonly json: Json[] = []
  /** Everything that arrived, in order: `init`, `doc`, `all`, `edit`, `sum`. */
  readonly order: string[] = []
  /** The same, with each `saved`, which comes at the pace the room saves. */
  readonly heard: string[] = []
  readonly saves: number[] = []
  /** What the room said it saved, of this tab and of the others. */
  readonly trusted: Uint8Array[] = []
  /** What it only saw go by: a crash of the room can still take it. */
  private unsure: Uint8Array[] = []
  private flying: { n: number; update: Uint8Array }[] = []
  readonly theirs: Clocks
  readonly mine: Set<number>
  me = ""
  sent = 0
  asked = 0
  marks = 0
  /** How many times it started over from the room. */
  restarts = 0
  answersAsk = true
  /** How long it takes to answer, in ms. What it writes in the meantime goes ahead. */
  answersIn = 0
  answersMarks = true
  /** Holds what the tab writes, instead of sending it. */
  held: Uint8Array[] | null = null
  closed: Closed | null = null
  private socket: WebSocket | null = null
  /** It has already received the page on this connection. */
  private isFresh = false
  /** It left, maybe in the middle of starting over. */
  private hasLeft = false
  private openings = 0
  private readonly name: string
  private readonly actor: string
  private readonly options: Options

  private constructor(name: string, actor: string, options: Options) {
    this.name = name
    this.actor = actor
    this.options = options
    this.theirs = options.theirs ?? new Map()
    this.mine = options.mine ?? new Set()
  }

  /** The same tab on a new connection, with everything it has on the screen. */
  back(options: Options = {}): Promise<DocPeer> {
    const { name, actor, state, theirs, mine } = this
    const kept = { ...this.options, state, theirs, mine }
    return DocPeer.open(name, actor, { ...kept, ...options })
  }

  get ws(): WebSocket {
    if (!this.socket) throw new Error("not connected")
    return this.socket
  }

  static async open(
    name: string,
    actor: string,
    options: Options = {},
  ): Promise<DocPeer> {
    const peer = new DocPeer(name, actor, options)
    await peer.connect(options.state)
    return peer
  }

  private async connect(state?: Uint8Array) {
    const { claims, editor = 0, bare } = this.options
    const doc = new Y.Doc()
    if (state) Y.applyUpdate(doc, state, "room")
    this.mine.add(doc.clientID)
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "room") this.push(update)
    })
    this.doc = doc
    const vector = Y.encodeStateVector(doc)
    const opening = packOpen({ n: ++this.openings, editor, vector })
    const query = bare ? "" : `?doc=${toBase64Url(opening)}`
    const token = await ticket(this.name, this.actor, claims)
    const ws = await dial(this.name, token, "https://app.test", query)
    this.socket = ws
    ws.binaryType = "arraybuffer"
    ws.addEventListener("message", (e) => {
      if (ws === this.socket) this.receive(e.data)
    })
    ws.addEventListener("close", ({ code, reason }) => {
      if (ws === this.socket) this.closed ??= { code, reason }
    })
    ws.accept()
    if (this.hasLeft) return ws.close(1000)
    ws.send("ping")
    if (bare) ws.send(opening)
  }

  // The room is the truth: a tab with nothing to confirm that sees another page replaces its own.
  private async compare(sum: string) {
    const isBusy = this.page?.write && (this.held || !this.isSaved)
    if (isBusy || this.refused || this.options.stubborn || this.restarts > 3)
      return
    if (sumOf(rootsOf(this.doc)) === sum) return
    this.restarts++
    this.ws.close(1000)
    this.socket = null
    this.sent = 0
    this.asked = 0
    this.saves.length = 0
    this.flying = []
    this.unsure = []
    this.isFresh = false
    await this.connect().catch(() => {
      this.closed = { code: 1006, reason: "" }
    })
  }

  /** Open and up to date with the room. */
  static async join(
    name: string,
    actor = "user:ana",
    options: Options = {},
  ): Promise<DocPeer> {
    const peer = await DocPeer.open(name, actor, options)
    await peer.ready()
    return peer
  }

  /**
   * Has the doc and, if it writes, has already given back what the room asked for and seen each
   * field created.
   */
  async ready(): Promise<void> {
    const synced = () => this.isFresh && (!this.page?.write || this.asked > 0)
    const isBorn = () => !this.page?.write || !this.blank.length
    const settled = () =>
      this.closed !== null || (synced() && this.isSaved && isBorn())
    await until(settled, "ready", 15_000)
  }

  /** The open fields that have nothing yet. */
  private get blank(): string[] {
    const { fields = [FIELD] } = this.options
    return fields.filter((field) => !this.doc.getXmlFragment(field).length)
  }

  // After giving back what the room asked for: before that, the room does not know that the field
  // has something in this tab's copy.
  private openFields() {
    if (!this.page?.write) return
    for (const field of this.blank)
      this.send(JSON.stringify({ t: "field", field, seed: "paragraph" }))
  }

  /** Up to which number the room said it saved. */
  get savedUpTo(): number {
    return Math.max(0, ...this.saves)
  }

  get isSaved(): boolean {
    return this.savedUpTo === this.sent || this.closed !== null
  }

  /** Everything this tab sent is saved, or it has already left. */
  async saved(): Promise<void> {
    await until(() => this.isSaved, "saved", 15_000)
  }

  out(): Promise<Closed> {
    return until(() => this.closed, "closed", 15_000)
  }

  get page(): DocFrame | undefined {
    return this.pages.at(-1)
  }

  get pages(): DocFrame[] {
    return this.json.filter((f) => f.t === "doc") as unknown as DocFrame[]
  }

  get refused(): Json | undefined {
    return this.json.find((f) => f.t === "refused")
  }

  refusal(): Promise<Json> {
    return until(() => this.refused, "refused", 15_000)
  }

  get text(): string {
    return textOf(this.doc)
  }

  get body(): Y.XmlText {
    return bodyOf(this.doc)
  }

  get state(): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc)
  }

  shows(text: string): Promise<boolean> {
    return until(() => this.text === text, `text ${text}`, 15_000)
  }

  type(text: string) {
    for (const letter of text) this.body.insert(this.body.length, letter)
  }

  push(update: Uint8Array, t: "edit" | "all" = "edit") {
    if (this.held) return void this.held.push(update)
    this.send(packDoc(t, ++this.sent, update))
    this.flying.push({ n: this.sent, update })
  }

  /** Its `all`: only its own characters that the room lacks, and everything that was deleted. */
  private own(vector: Uint8Array): Uint8Array {
    const known = Y.decodeStateVector(vector)
    const others = [...this.theirs].filter(([client]) => !this.mine.has(client))
    advance(known, others)
    return Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(known))
  }

  private note(t: string) {
    this.order.push(t)
    this.heard.push(t)
  }

  private trust(n: number) {
    this.heard.push("saved")
    this.saves.push(n)
    const settled = this.flying.filter((f) => f.n <= n)
    this.trusted.push(...settled.map((f) => f.update), ...this.unsure)
    this.flying = this.flying.filter((f) => f.n > n)
    this.unsure = []
  }

  /** Up to which clock of each clientID the room said it saved. */
  get sure(): Clocks {
    const sure: Clocks = new Map()
    for (const update of this.trusted) advance(sure, reachOf(update))
    return sure
  }

  release() {
    const { held } = this
    this.held = null
    for (const update of held ?? []) this.push(update)
  }

  here(state: unknown) {
    this.send(JSON.stringify({ t: "here", state }))
  }

  /** Asks the room to save now what it has. */
  save() {
    this.send(JSON.stringify({ t: "save" }))
  }

  /** Each character in its own entry, as if in different intervals. */
  typeInRows(text: string) {
    for (const letter of text) {
      this.type(letter)
      this.save()
    }
  }

  // What is written after leaving stays in the document and goes in the next open.
  send(frame: string | Uint8Array) {
    try {
      this.ws.send(frame)
    } catch {}
  }

  leave() {
    this.held = []
    this.hasLeft = true
    this.socket?.close(1000)
  }

  private receive(data: string | ArrayBuffer) {
    if (typeof data !== "string") return this.read(new Uint8Array(data))
    if (data === "pong") return
    if (data.startsWith(MARK)) {
      this.marks++
      if (this.answersMarks) this.send(data)
      return
    }
    const frame = JSON.parse(data) as Json
    this.json.push(frame)
    if (frame.t !== "people") this.note(String(frame.t))
    if (frame.t === "sum") void this.compare(String(frame.sum))
    this.meet(frame)
  }

  private meet(frame: Json) {
    if (frame.t === "init") this.me = frame.me as string
    const here = (frame.t === "init" ? frame.people : frame.set) ?? []
    for (const p of here as Here[]) this.people.set(p.id, p)
    for (const id of (frame.gone ?? []) as string[]) this.people.delete(id)
  }

  private read(frame: Uint8Array) {
    const message = readDoc(frame)
    if (!message) return
    const { t, n, data } = message
    if (t === "saved") return this.trust(n)
    this.note(t)
    if (t === "ask") return this.answer(data)
    if (t === "all") this.isFresh = true
    advance(this.theirs, reachOf(data))
    const into = t === "all" ? this.trusted : this.unsure
    into.push(data)
    Y.applyUpdate(this.doc, data, "room")
  }

  // What it only saw go by may have been lost.
  private answer(vector: Uint8Array) {
    this.unsure = []
    this.asked++
    const { socket } = this
    const reply = () => {
      if (socket !== this.socket) return
      // An answer from a read-only person would drop the connection.
      if (this.answersAsk && this.page?.write)
        this.push(this.own(vector), "all")
      this.openFields()
    }
    if (this.answersIn) setTimeout(reply, this.answersIn)
    else reply()
  }
}

/** What each one wrote, character by character, according to the log. */
export function authors(log: LogEntry[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of log) {
    if (e.kind !== "update") continue
    for (const s of Y.decodeUpdate(fromBase64(e.data)).structs)
      if (s instanceof Y.Item && s.content instanceof Y.ContentString)
        out[e.actor] = (out[e.actor] ?? "") + s.content.str
  }
  return out
}

/** The page that comes from the log alone. */
export function replay(log: LogEntry[]): Y.Doc {
  const doc = new Y.Doc()
  doc.transact(() => {
    for (const e of log)
      if (e.kind === "update") Y.applyUpdate(doc, fromBase64(e.data))
  })
  return doc
}

/** The page the API builds: the last snapshot it has, and the entries after it. */
export function rebuilt(api: FakeApi, name: string): Y.Doc {
  const { data = "", upto = 0 } = api.snapshots.get(name) ?? {}
  const doc = new Y.Doc()
  doc.transact(() => {
    if (data) Y.applyUpdate(doc, fromBase64(data))
    for (const e of api.log(name, DOC))
      if (e.kind === "update" && e.seq > upto)
        Y.applyUpdate(doc, fromBase64(e.data))
  })
  return doc
}

export const stateOf = async (name: string): Promise<DocState> =>
  (await internal(name, "state", { block: DOC })).json()

/** The plain text of a field, according to the room. */
export const roomText = async (name: string, field = FIELD): Promise<string> =>
  (await stateOf(name)).text[field] ?? ""

/** The page as the `state` route returns it: what the API uses to build an edit. */
export async function docOf(name: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, fromBase64((await stateOf(name)).data))
  return doc
}

/** The agent writes a paragraph at the end of the page, through the API. */
export const append =
  (text: string, field = FIELD) =>
  (doc: Y.Doc) => {
    const block = new Y.XmlElement("paragraph")
    block.insert(0, [new Y.XmlText(text)])
    doc.getXmlFragment(field).push([block])
  }

export interface Answer {
  status: number
  body: { seq?: number; repeated?: boolean; code?: string }
}

export async function callEdit(name: string, body: object): Promise<Answer> {
  const res = await internal(name, "edit", body)
  return { status: res.status, body: await res.json() }
}

export const editCall = (update: Uint8Array, extra: object = {}) => ({
  op: crypto.randomUUID(),
  actor: "agent:writer",
  by: "user:ana",
  name: "Writer",
  iat: Date.now(),
  editor: 0,
  update: toBase64(update),
  ...extra,
})

/** An edit by the agent from start to finish, as an API makes it. */
export async function agentWrites(
  name: string,
  text: string,
  extra: object = {},
): Promise<Answer> {
  const update = editOn(await docOf(name), append(text))
  return callEdit(name, editCall(update, extra))
}

/** Whether each entry gets in whole after those that come before it. */
export function opensInOrder(log: LogEntry[]): boolean {
  const doc = new Y.Doc()
  return log.every(({ kind, data }) => {
    if (kind === "update") Y.applyUpdate(doc, fromBase64(data))
    return !doc.store.pendingStructs && !doc.store.pendingDs
  })
}

/** The page that comes from the room's disk alone. */
export async function onDisk(name: string): Promise<Y.Doc> {
  const parts = await within(name, (o) => [...o.snapshot.parts()])
  const doc = new Y.Doc()
  doc.transact(() => {
    for (const part of parts) Y.applyUpdate(doc, part)
  })
  return doc
}

/** What the room told this tab it saved and is not on this page: characters and deletions. */
export function brokenIn(
  doc: Y.Doc,
  { trusted }: Pick<DocPeer, "trusted">,
): string[] {
  const { ds: gone } = Y.snapshot(doc)
  const isMissing = (client: number, clock: number) =>
    clock >= Y.getState(doc.store, client)
  return trusted.flatMap((update) => {
    const { structs, ds } = Y.decodeUpdate(update)
    const letters = structs
      .filter((s) => isMissing(s.id.client, s.id.clock + s.length - 1))
      .map((s) => `letter ${s.id.client} ${s.id.clock}`)
    const erased = [...ds.clients].flatMap(([client, ranges]) =>
      ranges
        .flatMap(({ clock, len }) =>
          Array.from({ length: len }, (_, i) => Y.createID(client, clock + i)),
        )
        .filter((id) => !Y.isDeleted(gone, id))
        .map((id) => `erased ${id.client} ${id.clock}`),
    )
    return [...letters, ...erased]
  })
}

/** A page made outside the room, like a template that the API keeps. */
export function pageWith(...texts: string[]): Y.Doc {
  const doc = new Y.Doc()
  doc.transact(() => texts.forEach((text) => void append(text)(doc)))
  return doc
}

/** The API has everything the room has. */
export const delivered = (name: string) =>
  until(async () => (await info(name, DOC)).pending === 0, "delivered")

/** The room deletes itself for being idle, with everything delivered. */
export const cool = (name: string) =>
  until(async () => (await expire(name)).expired, "cold", 10_000)

/** What the room's doc keeps for itself. */
export interface Insides {
  delay: number
  readonly outbox: { readonly parts: { delay: number } }
  readonly unsaved: Unsaved
  readonly snapshot: { parts(): Iterable<Uint8Array> }
  readonly page: Page
  readonly limits: Limits
  readonly log: { day: number } & Pick<Log, "append" | "last" | "spentToday">
  append(kind: string, author: Author, data: string | Uint8Array): number
  import(state: BlockState): void
  sweep(): void
}

export const within = <T>(name: string, run: (doc: Insides) => T) =>
  runInDurableObject(stubOf(name), (o: DurableObject) => {
    const { doc } = o as unknown as { doc: Insides | null }
    if (!doc) throw new Error("the doc is not in the room")
    return run(doc)
  }) as Promise<T>

/** Swaps the limits of the doc in a live room. They are gone if the room crashes. */
export async function limits(name: string, change: Partial<Limits>) {
  await patch(name, { limits: { ...LIMITS, ...change } })
  // The alarm already scheduled is from before the swap, and may be a minute away.
  await inside(name, (_, state) => state.storage.setAlarm(Date.now() + 1))
}

/** More than any test: the room only saves when something makes it. */
export const NEVER = 120_000

/** Changes how often the doc of a live room is saved. It goes back if the room crashes. */
export const pace = (name: string, ms: number) =>
  within(name, (doc) => {
    doc.delay = ms
    doc.outbox.parts.delay = ms
  })

/** Ana and Bia, with "ab" already delivered, in a room that saves at this pace from then on. */
export async function pair(name: string, ms = NEVER) {
  const ana = await DocPeer.join(name)
  const bia = await DocPeer.join(name, "user:bia")
  ana.type("a")
  await bia.shows("a")
  bia.type("b")
  await ana.shows("ab")
  await Promise.all([ana.saved(), bia.saved()])
  await delivered(name)
  await pace(name, ms)
  return [ana, bia] as const
}

export const rowsOf = (name: string): Promise<number> =>
  inside(
    name,
    (sql) => sql.exec<{ n: number }>("SELECT count(*) AS n FROM log").one().n,
  )

/** Hears what the rooms say at this level, and silences the console. */
export function hear(level: "info" | "warn" | "error") {
  const spy = vi.spyOn(console, level).mockImplementation(() => {})
  return (name: string, ev: string): Json[] =>
    spy.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Json)
      .filter((line) => line.room === name && line.ev === ev)
}

/** Swaps a method of the doc in a live room, and returns how to put the real one back. */
export async function patch(name: string, change: object) {
  await within(name, (doc) => void Object.assign(doc, change))
  return () =>
    within(name, (o) => {
      for (const key of Object.keys(change)) Reflect.deleteProperty(o, key)
    })
}

/** Numbers the way Yjs writes them, to build by hand what it would never write. */
export function varints(values: number[]): Uint8Array {
  const out: number[] = []
  for (let v of values) {
    for (; v > 127; v = Math.floor(v / 128)) out.push((v % 128) + 128)
    out.push(v)
  }
  return Uint8Array.from(out)
}

/**
 * One piece already deleted for each clientID: few bytes on the network, and hundreds in memory.
 */
export const manyClients = (from: number, count: number): Uint8Array => {
  const each = Array.from({ length: count }, (_, i) => [
    1,
    from + count - i,
    0,
    0,
    1,
  ])
  return varints([count, ...each.flat(), 0])
}

/** An update that only deletes these spans, `[clock, len]`, of one clientID. */
export const erasing = (client: number, ranges: [number, number][]) =>
  varints([0, 1, client, ranges.length, ...ranges.flat()])

type Reply = (call: SnapshotCall, count: number) => unknown

/** Listens to the snapshots of this room. Without an answer of its own, the fake API keeps them. */
export function onSnapshot(
  api: FakeApi,
  name: string,
  reply: Reply = () => {},
) {
  const calls: SnapshotCall[] = []
  api.on.set("snapshot", async (body) => {
    const call = snapshotOf(body)
    if (call?.room === name) {
      calls.push(call)
      const own = await reply(call, calls.length)
      if (own instanceof Response) return own
    }
    return api.keep(body)
  })
  return calls
}

/** The snapshot the room has and what the API confirmed. */
export const snapshotIn = async (name: string) => {
  const { snapshot } = await info(name, DOC)
  return snapshot as { upto: number; sent: number }
}

/** The alarm of the room, in how long it fires. */
export const alarmIn = async (name: string): Promise<number> => {
  const at = await inside(name, (_, state) => state.storage.getAlarm())
  return ((await at) ?? Infinity) - Date.now()
}
