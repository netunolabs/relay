import {
  type Block,
  type CloseCode,
  CONVERSATION_QUERY,
  conversationBlock,
  conversationOf,
  DOC,
  type DocMessage,
  eventOf,
  type HeardFrame,
  type InitFrame,
  type Level,
  type OpenRefusal,
  type Present,
  readDoc,
  type ShutFrame,
  toBase64Url,
} from "@netunolabs/relay-contract"
import type {
  AppEvent,
  AppEventInfo,
  AppPerson,
  AppPresence,
} from "./app-types.ts"
import type { BlockFrame, Frame } from "./frames.ts"
import { Listeners } from "./listeners.ts"
import type { RoomHost, RoomOptions } from "./options.ts"
import {
  fits,
  keep,
  type Me,
  type Person,
  Presence,
  type PresenceState,
  peopleOf,
} from "./presence.ts"
import { RelaySocket, type Status } from "./socket.ts"
import {
  type ClosedReason,
  enteredAs,
  isFinal,
  type RelayIssue,
  type RoomStatus,
  type SaveStatus,
  worstOf,
} from "./status.ts"
import { Handle, isSame, type Openable, State } from "./store.ts"

/** A block open in this room, seen from the connection. */
export interface RoomBlock {
  /** @internal */
  readonly block: Block
  /** @internal Asks for the doc from what it already has. A conversation sends nothing. */
  opening?(): Uint8Array<ArrayBuffer>
  /** @internal The new ticket already says the level, before the connection opens. */
  leveled?(level: Level): void
  /** @internal */
  received(frame: BlockFrame): void
  /** @internal */
  read?(message: DocMessage): void
  /** @internal Someone entered, left or changed what they share. */
  people?(): void
  /** @internal It dropped, and comes back by itself. */
  dropped(): void
  /** @internal The room stopped for good. */
  ended(reason: ClosedReason): void
  /** @internal The block did not open, or was deleted. `not_found` and `disabled` are final. */
  shut(code: OpenRefusal): void
  /** @internal The room closed the connection because of what this block just sent. */
  blamed(): void
}

export interface RoomView<P = AppPresence> {
  status: RoomStatus
  me: Me<P>
  /** Everyone, one entry per person or agent, this one too. */
  people: readonly Person<P>[]
  /** @internal The other connections, also this person's in another tab. */
  others: readonly Present<P>[]
  /** What is left to save, over everything open in the room. */
  save: SaveStatus
}

interface Seat {
  readonly it: RoomBlock
  /**
   * `gone`: it does not exist here. Only someone asking brings it back, not the next connection.
   */
  phase: "idle" | "asked" | "open" | "shut" | "gone"
  tries: number
  timer: ReturnType<typeof setTimeout> | undefined
}

const CONNECTING: RoomStatus = { phase: "connecting" }
// A URL that is too long is refused before it reaches the room.
const MAX_QUERY_CHARS = 1_800
/** How many conversations the room accepts on one connection. */
const MAX_CONVERSATIONS = 16
const ANSWER_MS = 20_000
const SHUT_MS = 1_000
const MAX_SHUT_MS = 60_000
const BRIEF_MS = 3_000

const same = (a: RoomStatus, b: RoomStatus) =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * A room, with a single connection: who is here, the events that are not kept and the blocks open
 * in it. Coming back from a drop reopens them all.
 */
export class Room implements Openable<RoomView> {
  readonly id: string
  /** @internal */
  readonly client: RoomHost
  /** @internal */
  readonly presence: Presence
  /** Something went wrong. */
  readonly onIssue = new Listeners<[RelayIssue]>()
  // With the type written out: without an app's `Register`, the `.d.ts` would keep an `unknown` in
  // its place.
  readonly onEvent: Listeners<[event: AppEvent, info: AppEventInfo]> =
    new Listeners()
  /** It entered, or came back: some event may have been lost until now. */
  readonly onEnter = new Listeners<[]>()
  /** @internal */
  status: RoomStatus = CONNECTING
  private readonly initial: PresenceState
  private readonly state: State<RoomView<PresenceState>>
  private readonly handles = new Map<Block, Handle<Openable>>()
  private readonly seats = new Map<Block, Seat>()
  private socket: RelaySocket | null = null
  /** Whose is the last frame the room may refuse. */
  private last: RoomBlock | null = null
  private openings = 0
  /** What was asked for in the URL of this connection. */
  private pending: Block[] = []
  private lingering: ReturnType<typeof setTimeout> | undefined
  /** What the current view was made from. */
  private seen: { peers: Presence["peers"]; status: RoomStatus } | null = null

  /** @internal */
  constructor(client: RoomHost, id: string, { initialPresence }: RoomOptions) {
    this.client = client
    this.id = id
    // It goes through `unknown`: an app's `interface` does not convert directly to the wire JSON.
    this.initial = (initialPresence ?? {}) as unknown as PresenceState
    this.presence = new Presence(
      (frame) => this.send(frame),
      () => this.moved(),
      this.initial,
    )
    this.state = new State<RoomView<PresenceState>>({
      status: CONNECTING,
      me: this.myself(),
      people: [],
      others: [],
      save: "saved",
    })
  }

  get = (): RoomView => this.state.get() as unknown as RoomView

  subscribe = (listener: () => void) => this.state.subscribe(listener)

  /** @internal */
  get isStopped(): boolean {
    return this.status.phase === "closed"
  }

  /** @internal */
  get canWrite(): boolean {
    return this.status.phase === "live"
  }

  /** @internal */
  open() {
    if (this.socket) return
    const { client, id } = this
    // Later: an effect opens the room, and the listeners' effects may still be about to run.
    if (!fits(this.initial))
      queueMicrotask(() =>
        this.onIssue.tell({ source: "presence", code: "too_big" }),
      )
    client.vault.watch()
    if (!client.vault.isOpen) return this.end("signed_out")
    this.socket = new RelaySocket({
      room: id,
      ticket: (signal) => client.options.ticket({ room: id, signal }),
      query: () => this.query(),
      onLevel: (level) => {
        for (const { it } of this.seats.values()) it.leveled?.(level)
      },
      onMessage: (data) => this.hear(data),
      onStatus: (status, reason, code) => this.follow(status, reason, code),
    })
    this.socket.connect()
  }

  /** @internal */
  close() {
    this.hangUp()
    this.presence.forget()
    this.refresh()
  }

  /** @internal Reopens what stopped for good: the room, or only the blocks it refused. */
  retry() {
    if (this.isStopped) {
      this.hangUp()
      this.open()
    }
    for (const seat of this.seats.values())
      if (seat.phase === "shut" || seat.phase === "gone") this.ask(seat)
    for (const handle of this.handles.values()) handle.retry()
  }

  /** @internal The person signed out. Nothing comes back through this room. */
  expel() {
    // In a closed room nobody uses its blocks, but they still hold in memory what they showed.
    if (!this.socket && !this.isStopped) this.handles.clear()
    if (!this.socket) return
    this.cut()
    this.end("signed_out")
  }

  private cut() {
    const { socket } = this
    // First: destroying it also reports a status, and this is not a drop.
    this.socket = null
    socket?.destroy()
    this.last = null
  }

  // What this tab shares stays: the same person comes back, on the same screen.
  private hangUp() {
    this.cut()
    this.status = CONNECTING
    clearTimeout(this.lingering)
    this.presence.clear()
    this.drop()
    this.refresh()
  }

  /** @internal The block with this name, one per tab. `make` only runs the first time. */
  handleOf<T extends Openable>(block: Block, make: () => T): Handle<T> {
    const known = this.handles.get(block)
    if (known) return known as unknown as Handle<T>
    const handle = new Handle(make(), this.client.graceMs)
    this.handles.set(block, handle as unknown as Handle<Openable>)
    return handle
  }

  /** @internal */
  closeBlocks() {
    for (const handle of this.handles.values()) handle.close()
  }

  /** @internal The browser databases the blocks use, for browsers that cannot list them. */
  databases(): string[] {
    return [...this.handles.keys()].map((b) =>
      this.client.vault.name(this.id, b),
    )
  }

  /**
   * @internal A block starts to listen to this room, and is opened on each connection. The returned
   * function stops it.
   */
  attach(it: RoomBlock): () => void {
    this.unseat(it.block)
    if (conversationOf(it.block) !== null) this.makeRoom()
    const seat: Seat = { it, phase: "idle", tries: 0, timer: undefined }
    this.seats.set(it.block, seat)
    const { status } = this
    if (status.phase === "closed") this.tellEnd(it, status.reason)
    else this.ask(seat)
    return () => {
      if (this.seats.get(it.block) === seat) this.unseat(it.block)
      if (this.last === it) this.last = null
      this.refresh()
    }
  }

  // Going fast through many conversations leaves each one open for the wait: these give up their
  // place.
  private makeRoom() {
    let left = [...this.seats.keys()].filter(
      (b) => conversationOf(b) !== null,
    ).length
    for (const [block, handle] of this.handles) {
      if (left < MAX_CONVERSATIONS) return
      if (conversationOf(block) === null || !handle.isLeaving) continue
      if (handle.it.save === "saving") continue
      handle.close()
      left--
    }
  }

  private unseat(block: Block) {
    const seat = this.seats.get(block)
    if (!seat) return
    clearTimeout(seat.timer)
    this.seats.delete(block)
    if (seat.phase !== "asked" && seat.phase !== "open") return
    // What it shared goes away now: with the doc closed, the cursor would stand still for everyone
    // else.
    this.presence.flush()
    this.leaveBlock(block)
  }

  private leaveBlock(block: Block) {
    this.send(JSON.stringify({ t: "close", block }))
  }

  /**
   * @internal A new number for a request for the doc: it tells its answer from that of an earlier
   * one.
   */
  nextOpening(): number {
    return ++this.openings
  }

  /** @internal Asks for the block again, without closing the connection. */
  reopen(it: RoomBlock) {
    const seat = this.seats.get(it.block)
    if (seat?.it === it) this.ask(seat)
  }

  /** @internal Sends something on behalf of a block, and says whether it was sent. */
  sendAs(it: RoomBlock, data: string | Uint8Array<ArrayBuffer>): boolean {
    if (!this.send(data)) return false
    this.last = it
    return true
  }

  /** Merges into what this tab shares. False, with nothing changed, if it passes the limit. */
  share = (patch: Partial<AppPresence>): boolean => {
    const isFine = this.presence.update(patch as unknown as PresenceState)
    if (!isFine) this.onIssue.tell({ source: "presence", code: "too_big" })
    return isFine
  }

  /**
   * Tells everyone else, or only the ids in `to`. It is not kept and does not wait for a
   * connection: false if read-only, offline or too big.
   */
  broadcast = (event: AppEvent, { to }: { to?: string[] } = {}): boolean => {
    if (!this.canWrite) return false
    const fine = eventOf({ event, ...(to ? { to } : {}) })
    if (!fine) {
      const code = eventOf({ event }) ? "malformed" : "too_big"
      this.onIssue.tell({ source: "event", code })
    }
    return fine !== null && this.send(JSON.stringify({ t: "event", ...fine }))
  }

  /** @internal A block changed something the room shows. */
  refresh() {
    const before = this.state.get()
    const all = [...this.handles.values()].map(({ it }) => it.save)
    const save = worstOf(all.filter((one) => one !== undefined))
    const now = this.myself()
    const me = isSame(before.me, now) ? before.me : now
    this.state.set({ ...before, ...this.crowd(before), me, save })
  }

  private get isIn(): boolean {
    const { phase } = this.status
    return phase === "live" || phase === "readonly"
  }

  private myself(): Me {
    const { me, peers, mine } = this.presence
    const own = this.isIn ? peers.get(me ?? "")?.present : undefined
    const who = own?.person ?? { id: this.client.person, name: null }
    return { ...who, level: own?.connection.level ?? null, presence: mine }
  }

  private crowd({ status: before, others, people }: RoomView<PresenceState>) {
    const { status, seen } = this
    const { me, peers } = this.presence
    if (seen?.peers === peers && seen.status === status) return {}
    this.seen = { peers, status }
    const shown = this.isIn ? [...peers.values()] : []
    const all = shown.map(({ present }) => present)
    const rest = all.filter(({ connection }) => connection.id !== me)
    return {
      status: same(before, status) ? before : status,
      others: keep(others, rest),
      people: peopleOf(shown, me, people),
    }
  }

  private moved() {
    for (const { it } of this.seats.values()) it.people?.()
    this.refresh()
  }

  private send(data: string | Uint8Array<ArrayBuffer>): boolean {
    return this.socket?.send(data) ?? false
  }

  // Opened in the URL, the room answers with it along with who is there.
  private query(): [string, string][] {
    const pairs: [string, string][] = []
    this.pending = []
    let conversations = 0
    for (const seat of this.seats.values()) {
      if (seat.phase === "gone") continue
      const { it } = seat
      const conversation = conversationOf(it.block)
      const doc = toBase64Url(it.opening?.() ?? new Uint8Array())
      if (conversation === null && doc.length > MAX_QUERY_CHARS) continue
      if (conversation !== null && ++conversations > MAX_CONVERSATIONS) continue
      pairs.push(
        conversation === null
          ? ["doc", doc]
          : [CONVERSATION_QUERY, conversation],
      )
      this.pending.push(it.block)
      this.await(seat)
    }
    return pairs
  }

  // Outside the room nobody hears the request: it goes with the next connection.
  private ask(seat: Seat) {
    clearTimeout(seat.timer)
    seat.phase = "idle"
    if (this.presence.me === null) return
    const { it } = seat
    const frame =
      it.opening?.() ?? JSON.stringify({ t: "open", block: it.block })
    this.await(seat)
    this.send(frame)
  }

  // A request lost in the room does not come back by itself: without the deadline, the screen would
  // wait forever.
  private await(seat: Seat) {
    clearTimeout(seat.timer)
    seat.phase = "asked"
    seat.timer = setTimeout(
      () => {
        seat.tries++
        this.ask(seat)
      },
      ANSWER_MS * 2 ** Math.min(seat.tries, 3),
    )
  }

  // On a slow network, the answer waits behind what the room already sent.
  private stillComing() {
    for (const seat of this.seats.values())
      if (seat.phase === "asked") this.await(seat)
  }

  private hear(data: ArrayBuffer | string) {
    if (typeof data !== "string") {
      const message = readDoc(new Uint8Array(data))
      if (message) this.seats.get(DOC)?.it.read?.(message)
    } else this.receive(JSON.parse(data) as Frame)
    this.stillComing()
    this.refresh()
  }

  private receive(frame: Frame) {
    switch (frame.t) {
      case "init":
        return this.enter(frame)
      case "people":
        return this.presence.apply(frame)
      case "event":
        return this.heard(frame)
      case "shut":
        return this.shut(frame)
      default: {
        const block =
          "conversation" in frame
            ? conversationBlock(frame.conversation)
            : "block" in frame
              ? frame.block
              : DOC
        const seat = this.seats.get(block)
        if (!seat) return
        if (frame.t === "conversation" || frame.t === "doc") {
          clearTimeout(seat.timer)
          seat.phase = "open"
          seat.tries = 0
        }
        seat.it.received(frame)
      }
    }
  }

  private enter(frame: InitFrame) {
    this.status = enteredAs(frame.level)
    this.presence.apply(frame)
    this.presence.announce()
    clearTimeout(this.lingering)
    // Whoever left while connecting had no way to say so.
    for (const block of this.pending)
      if (!this.seats.has(block)) this.leaveBlock(block)
    this.pending = []
    for (const seat of this.seats.values())
      if (seat.phase === "idle") this.ask(seat)
    this.refresh()
    this.onEnter.tell()
  }

  private heard({ event, from }: HeardFrame) {
    const has = ({ connections }: AppPerson) =>
      connections.some(({ id }) => id === from)
    const sender = this.get().people.find(has) ?? null
    const info = { from: sender, isServer: from === null }
    this.onEvent.tell(event as AppEvent, info)
  }

  private shut({ block, code }: ShutFrame) {
    const seat = this.seats.get(block)
    if (!seat) return
    clearTimeout(seat.timer)
    seat.phase = isFinal(code) ? "gone" : "shut"
    seat.it.shut(code)
    const conversation = conversationOf(block)
    this.onIssue.tell(
      conversation === null
        ? { source: "doc", code }
        : { source: "conversation", conversation, code },
    )
    // A listener may have closed the block, or already asked again.
    if (this.seats.get(block) !== seat || seat.phase !== "shut") return
    const growing = SHUT_MS * 2 ** Math.min(seat.tries++, 6)
    const wait = Math.min(growing, MAX_SHUT_MS) * (1 + Math.random())
    seat.timer = setTimeout(() => this.ask(seat), wait)
  }

  // Open is not accepted yet, and accepted does not say the level yet: `init` does.
  private follow(status: Status, reason: string, code: CloseCode | null) {
    if (!this.socket || status === "connecting" || status === "connected")
      return
    const { last } = this
    this.last = null
    if (code === "bad_message" || code === "too_big") last?.blamed()
    // Whoever learned of the blame may have closed the room.
    if (!this.socket) return
    if (status === "denied") return this.end(endedBy(reason, code))
    if (this.status.phase !== "offline") {
      const since = Date.now()
      this.status = { phase: "offline", since, code, isBrief: true }
      this.lingering = setTimeout(() => this.linger(), BRIEF_MS)
    } else if (this.status.code !== code) this.status = { ...this.status, code }
    this.presence.clear()
    this.drop()
    this.refresh()
  }

  private linger() {
    if (this.status.phase !== "offline") return
    this.status = { ...this.status, isBrief: false }
    this.refresh()
  }

  private end(reason: ClosedReason) {
    this.status = { phase: "closed", reason }
    if (reason === "signed_out") this.presence.forget()
    else this.presence.clear()
    this.settle()
    for (const { it, phase } of this.seats.values())
      if (phase !== "gone" || reason !== "outdated") this.tellEnd(it, reason)
    if (reason === "not_found" || reason === "signed_out") this.forget()
    clearTimeout(this.lingering)
    this.refresh()
    this.onIssue.tell({ source: "room", code: reason })
  }

  // A closed block still holds in memory what it showed. An open one comes back with `retry`.
  private forget() {
    for (const [block, { isOpen }] of this.handles)
      if (!isOpen) this.handles.delete(block)
  }

  // An old app keeps editing its copy: what is missing goes when the page reloads.
  private tellEnd(it: RoomBlock, reason: ClosedReason) {
    if (reason === "outdated") it.dropped()
    else it.ended(reason)
  }

  private drop() {
    this.settle()
    for (const { it, phase } of this.seats.values())
      if (phase !== "gone") it.dropped()
  }

  /** No request stands: the next connection makes them all again. */
  private settle() {
    for (const seat of this.seats.values()) {
      clearTimeout(seat.timer)
      seat.tries = 0
      if (seat.phase !== "gone") seat.phase = "idle"
    }
  }
}

const FINAL: ClosedReason[] = [
  ...(["bad_message", "forbidden", "too_big", "outdated"] as const),
  ...(["not_found", "unauthenticated"] as const),
]

/** What the room said on closing or, without a connection, what your API answered. */
const endedBy = (reason: string, code: CloseCode | null): ClosedReason =>
  FINAL.find((known) => known === (code ?? reason)) ?? "conflict"
