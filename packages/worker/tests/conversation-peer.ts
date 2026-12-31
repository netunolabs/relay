import {
  applyLine,
  type ConversationState,
  conversationBlock,
  type Line,
  MARK,
  type Message,
  type Part,
  type Turn,
  type TurnRequest,
  type Waiting,
} from "@netunolabs/relay-contract"
import type { Claims } from "@netunolabs/relay-contract/ticket"
import {
  born,
  CHAT,
  type Closed,
  dial,
  type FakeApi,
  inside,
  internal,
  ticket,
  until,
  wait,
} from "./harness.ts"

export { savedOf } from "./harness.ts"

export const AGENT = "agent:writer"

export const text = (said: string): Part[] => [{ type: "text", text: said }]
export const textOf = (parts: Part[] = []): string =>
  parts.map((p) => (p.type === "text" ? p.text : `[${p.name}]`)).join("")

type AnyFrame = { t: string } & Record<string, unknown>

/** A tab open in a room, without any block. Proves that it reads, and keeps what it received. */
export class Tab {
  readonly frames: AnyFrame[] = []
  closed: Closed | null = null
  readonly ws: WebSocket

  protected constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener("message", (e) => this.receive(e.data))
    ws.addEventListener("close", ({ code, reason }) => {
      this.closed ??= { code, reason }
    })
    ws.accept()
    ws.send("ping")
  }

  static async open(
    name: string,
    actor: string,
    claims: Partial<Claims> = {},
  ): Promise<Tab> {
    const tab = new Tab(await dial(name, await ticket(name, actor, claims)))
    await until(() => tab.closed || tab.of("init").length, "opened")
    return tab
  }

  of(t: string): AnyFrame[] {
    return this.frames.filter((f) => f.t === t)
  }

  send(frame: object) {
    this.ws.send(JSON.stringify(frame))
  }

  out(): Promise<Closed> {
    return until(() => this.closed, "closed", 15_000)
  }

  protected receive(data: string | ArrayBuffer) {
    // The doc of the room comes in binary, and is not for this tab.
    if (typeof data !== "string" || data === "pong") return
    if (data.startsWith(MARK)) return this.ws.send(data)
    const frame = JSON.parse(data) as AnyFrame
    this.frames.push(frame)
    this.apply(frame)
  }

  protected apply(_frame: AnyFrame) {}
}

/**
 * A tab in a conversation. Builds the screen from the frames alone, and counts what does not fit.
 */
export class ConversationTab extends Tab {
  readonly conversation: string
  readonly messages = new Map<string, Message>()
  readonly answering = new Map<string, Turn>()
  waiting: Waiting[] = []
  /** Pieces that do not continue what the screen already had. */
  gaps = 0

  private constructor(ws: WebSocket, conversation: string) {
    super(ws)
    this.conversation = conversation
  }

  static override async open(
    name: string,
    actor: string,
    claims: Partial<Claims> = {},
    conversation = CHAT,
  ): Promise<ConversationTab> {
    const token = await ticket(name, actor, claims)
    const ws = await dial(
      name,
      token,
      undefined,
      `?conversation=${conversation}`,
    )
    const tab = new ConversationTab(ws, conversation)
    await until(
      () => tab.closed || tab.of("conversation").length || tab.isShut,
      "opened",
    )
    return tab
  }

  /** The room did not open this conversation, or closed it, and the connection goes on. */
  get isShut(): boolean {
    const block = conversationBlock(this.conversation)
    const isOurs = ({ t, ...f }: AnyFrame) =>
      t === "shut"
        ? f.block === block
        : t === "conversation" && f.conversation === this.conversation
    return this.frames.findLast(isOurs)?.t === "shut"
  }

  post(said: string | Part[], id: string = crypto.randomUUID(), to?: string[]) {
    const parts = typeof said === "string" ? text(said) : said
    const { conversation } = this
    this.send({ t: "post", conversation, id, parts, ...(to ? { to } : {}) })
  }

  ask(said: string, id?: string, to = [AGENT]) {
    this.post(said, id, to)
  }

  stop(id: string) {
    this.send({ t: "stop", conversation: this.conversation, id })
  }

  retry(id: string) {
    this.send({ t: "retry", conversation: this.conversation, id })
  }

  /** Who waits: `message agent`, in queue order. */
  get queue(): string[] {
    return this.waiting.map(({ id, agent }) => `${id} ${agent}`)
  }

  get list(): Message[] {
    return [...this.messages.values()]
  }

  get texts(): string[] {
    return this.list.map((m) => textOf(m.parts))
  }

  /** The messages that are answers from agents. */
  get answers(): Message[] {
    return this.list.filter((m) => m.replyTo)
  }

  posted(id: string): Promise<number> {
    const found = () => this.of("posted").findLast((f) => f.id === id)
    return until(found, `posted ${id}`).then((f) => f.seq as number)
  }

  refused(id: string): Promise<string> {
    const found = () => this.of("refused").find((f) => f.id === id)
    return until(found, `refused ${id}`).then((f) => f.code as string)
  }

  /** What an agent has already said on the screen, so far. */
  heard(said: string): Promise<boolean> {
    const spoken = () =>
      [...this.answering.values()].map((l) => textOf(l.parts))
    return until(() => spoken().includes(said), `heard ${said}`)
  }

  answered(count = 1, ms?: number): Promise<Message[]> {
    const done = () => (this.answers.length >= count ? this.answers : null)
    return until(done, `${count} answered`, ms)
  }

  protected override apply(frame: AnyFrame) {
    // A tab receives the frames of every conversation it opened. This one only draws its own.
    if (frame.conversation !== this.conversation) return
    if (frame.t === "conversation") {
      for (const m of frame.messages as Message[]) this.messages.set(m.id, m)
      for (const l of frame.answering as Turn[]) this.answering.set(l.id, l)
      this.waiting = (frame.waiting as Waiting[] | undefined) ?? []
    } else if (frame.t === "message") {
      const message = frame.message as Message
      this.messages.set(message.id, message)
      this.answering.delete(message.id)
    } else if (frame.t === "answering") {
      const turn = frame.turn as Turn
      this.answering.set(turn.id, turn)
    } else if (frame.t === "waiting") this.waiting = frame.waiting as Waiting[]
    else if (frame.t === "end") this.answering.delete(frame.id as string)
    else if (frame.t === "turn")
      for (const { id, v, lines } of frame.set as Piece[])
        this.grow(id, v, lines)
  }

  private grow(id: string, v: number, lines: Line[]) {
    const turn = this.answering.get(id)
    if (turn?.v !== v - 1) this.gaps++
    if (!turn) return
    turn.v = v
    turn.parts = lines.reduce(applyLine, turn.parts)
  }
}

interface Piece {
  id: string
  v: number
  lines: Line[]
}

type Out = ReadableStreamDefaultController<Uint8Array>

/** An answer that the test writes, line by line. */
export class Speech {
  readonly request: TurnRequest
  readonly signal: AbortSignal
  readonly body: ReadableStream<Uint8Array>
  cancelled = false
  private readonly steps: ((out: Out) => void)[] = []

  constructor(request: TurnRequest, signal: AbortSignal) {
    this.request = request
    this.signal = signal
    this.body = new ReadableStream({
      start: (out) => void this.pump(out),
      cancel: () => {
        this.cancelled = true
      },
    })
  }

  // The clock belongs to the room: written straight by the test, the piece would be read in the
  // test's context, and the room could not save.
  private async pump(out: Out) {
    while (!this.cancelled) {
      await wait(2)
      for (const step of this.steps.splice(0)) step(out)
    }
  }

  private queue(step: (out: Out) => void) {
    this.steps.push((out) => {
      if (!this.cancelled) step(out)
    })
  }

  raw(bytes: string | Uint8Array) {
    const chunk =
      typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes
    this.queue((out) => out.enqueue(chunk))
  }

  say(...lines: (string | object)[]) {
    const all = lines.map((l) =>
      typeof l === "string" ? { type: "text", delta: l } : l,
    )
    this.raw(all.map((l) => `${JSON.stringify(l)}\n`).join(""))
  }

  /** The room has already heard everything that came before. */
  mark(cursor: string) {
    this.say({ type: "mark", cursor })
  }

  finish(parts?: Part[]) {
    this.say({ type: "finish", ...(parts ? { parts } : {}) })
  }

  close() {
    this.queue((out) => out.close())
  }

  /** The network goes down midway. */
  fail() {
    this.queue((out) => out.error(new Error("network")))
  }
}

/** The agents on the other side of the API. */
export class Agents {
  readonly speeches: Speech[] = []
  /** Answers in place of an agent: a refusal, a failure. */
  refuse: ((request: TurnRequest) => Response | null) | null = null

  constructor(api: FakeApi) {
    // The room of a test that already ended may still insist, or wake up from an alarm.
    const old = new Set(born)
    api.on.set("turn", (body, { signal }) => {
      const request = JSON.parse(body) as TurnRequest
      if (old.has(request.room)) return new Response("", { status: 404 })
      const refused = this.refuse?.(request)
      if (refused) return refused
      const speech = new Speech(request, signal)
      this.speeches.push(speech)
      return new Response(speech.body)
    })
  }

  /** Request number `n`, counting from the first. */
  async turn(n = 0): Promise<Speech> {
    return until(() => this.speeches[n], `turn ${n}`)
  }

  /** The first request to this agent: two that go out together arrive in any order. */
  async turnOf(agent: string): Promise<Speech> {
    const isTheirs = ({ request }: Speech) => request.agent === agent
    return until(() => this.speeches.find(isTheirs), `the turn of ${agent}`)
  }
}

export const rows = (name: string, table: string) =>
  inside(name, (sql) => sql.exec(`SELECT * FROM ${table}`).toArray())

export const stateOf = async (
  name: string,
  conversation = CHAT,
): Promise<ConversationState> =>
  (
    await internal(name, "state", { block: conversationBlock(conversation) })
  ).json()
