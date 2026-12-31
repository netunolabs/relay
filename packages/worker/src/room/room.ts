import {
  agentsOf,
  type CallRefusal,
  Close,
  CONVERSATION_QUERY,
  conversationBlock,
  conversationOf,
  DOC,
  type EditCall,
  editOf,
  eventOf,
  fieldOf,
  fromBase64Url,
  type HeardFrame,
  type HistoryAnswer,
  type HistoryCall,
  historyOf,
  isBlock,
  isEditor,
  isName,
  jsonChars,
  type Kick,
  type MessageCall,
  messageCallOf,
  type Block as Name,
  type Opening,
  type OpenRefusal,
  openingOf,
  type PeopleState,
  type PresenceCall,
  personOf,
  presenceOf,
  type RoomEvent,
  readDoc,
  type ShutFrame,
} from "@netunolabs/relay-contract"
import type { Admission } from "@netunolabs/relay-contract/ticket"
import { Conversation } from "../conversation/conversation.ts"
import { openNext } from "../conversation/slots.ts"
import { CONVERSATION_MIGRATIONS } from "../conversation/store.ts"
import { Doc } from "../doc/doc.ts"
import { DOC_MIGRATIONS } from "../doc/schema.ts"
import type { Env } from "../env.ts"
import { modeOf, ttlOf } from "../rooms.ts"
import { causeOf } from "../telemetry.ts"
import { NOWHERE, type Upstream, upstreamOf } from "../upstream/index.ts"
import {
  BLOCK_MIGRATIONS,
  type Block,
  type BlockHost,
  NotFound,
} from "./block.ts"
import { coloHere } from "./colo.ts"
import { type Badge, Door, type Frame, Header, Malformed } from "./door.ts"
import { GUEST_MIGRATIONS } from "./guests.ts"
import { Meta } from "./meta.ts"
import { Queue } from "./queue.ts"
import { refusal } from "./refusal.ts"

const MAX_CONVERSATIONS = 500
const MAX_CONVERSATIONS_OPEN = 16
// The charge for making the room fetch a block from the API: in a loop, new names would be one
// request each.
const LOAD_COST = 50_000
// Reading costs much less than writing, but an open brings a lot for a request of a few bytes.
const READING_COST = 0.1
const LOADS_AT_ONCE = 3
const DELIVERIES_AT_ONCE = 4
const LOOK_AGAIN_MS = 200
const WAITING_MS = 1_000
const SETTLE_MS = 1_000
const DAY = 86_400_000
const WRITES = new Set<unknown>(["event", "field", "post", "stop", "retry"])

const ok = () => Response.json({ ok: true })

function bytesOf(param: string): Uint8Array {
  try {
    return fromBase64Url(param)
  } catch {
    throw new Malformed("not base64url")
  }
}

/**
 * A room: who is here, the events that are not kept and the blocks that keep. The real log of
 * each block is the one of the `upstream`.
 */
export class Room extends Door {
  private doc: Doc | null = null
  private readonly conversations = new Map<string, Conversation>()
  private readonly meta: Meta
  private readonly host: BlockHost
  private nextNumber = 1
  /** Whether the tables exist. */
  private ready = false
  private waking: number | null = null
  private round: Promise<void> | null = null
  private looking: ReturnType<typeof setTimeout> | null = null
  private colo: Promise<string | null> | null = null
  /** The last day the log mentioned the limit. */
  private dayFullSaid = 0

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql } = ctx.storage
    this.meta = new Meta(sql)
    this.host = {
      sql,
      meta: this.meta,
      telemetry: this.telemetry,
      loads: new Queue(LOADS_AT_ONCE),
      limits: () => this.limits,
      room: () => this.room,
      // A block opened before the relay stopped keeping rooms goes on with what is left to deliver.
      upstream: () => this.upstream ?? NOWHERE,
      sockets: () => this.sockets(),
      who: (ws) => this.who(ws),
      remember: (ws, who) => this.remember(ws, who),
      send: (ws, who, frame) => this.send(ws, who, frame),
      tell: (some, frame, except) => this.tellSome(some, frame, except),
      drop: (ws, code, reason) => this.drop(ws, code, reason),
      guard: (ws, work) => {
        const who = this.who(ws)
        if (who) this.guard(ws, who, work)
      },
      charge: (person, bytes) => this.charge(person, bytes),
      owe: (person, work) => this.owe(person, work),
      isStale: (who, iat) => this.isStale(who, iat),
      wrote: (agent, ms) => {
        this.guests.wrote(agent, ms)
        this.wakeIn(ms)
      },
      dayIsFull: (bytes) => this.dayIsFull(bytes),
      dayShare: () => this.spentToday() / this.dayLimit(),
      hasCarried: () => this.carried() > 0,
      advance: (first) => this.advance(first),
      transaction: (work) => ctx.storage.transactionSync(work),
      wakeIn: (ms) => this.wakeIn(ms),
      gone: async (block, { at, room }) =>
        room ? this.erase(at) : this.eraseBlock(block),
    }
    void ctx.blockConcurrencyWhile(async () => {
      await this.alarms.restore()
      if (!this.meta.exists) return
      this.room ||= this.meta.get("room", "")
      this.prepare()
      const saved = "SELECT n, name FROM blocks ORDER BY n"
      const rows = sql.exec<{ n: number; name: Name }>(saved).toArray()
      this.nextNumber = (rows.at(-1)?.n ?? 0) + 1
      for (const { n, name } of rows) this.make(name, n)
      this.seat()
      this.guests.restore()
      // The doc goes last: it looks at how much the others already wrote today.
      for (const conversation of this.conversations.values())
        conversation.wake()
      this.doc?.wake()
      this.closeRemovedKeys()
      this.advance()
    })
  }

  // On waking, the room only has the badges: one read of each tells who opened what.
  private seat() {
    for (const ws of this.sockets()) {
      const who = this.who(ws)
      if (who) for (const block of this.openTo(who)) block.seat(ws, who)
    }
  }

  /** Who keeps this room, or `null` if nobody does. */
  private get upstream(): Upstream | null {
    return upstreamOf(this.env, this.room, this.ctx.id)
  }

  private openTo({ doc, conversations = [] }: Badge): Block[] {
    const some = conversations.flatMap(
      (conversation) => this.conversations.get(conversation) ?? [],
    )
    return doc?.open && this.doc ? [this.doc, ...some] : some
  }

  private prepare() {
    if (this.ready) return
    const isNew = !this.meta.exists
    this.ctx.storage.transactionSync(() => {
      this.meta.migrate({
        room: [() => this.gate.create()],
        guests: GUEST_MIGRATIONS,
        blocks: BLOCK_MIGRATIONS,
        doc: DOC_MIGRATIONS,
        conversation: CONVERSATION_MIGRATIONS,
      })
      if (isNew) this.meta.set("room", this.room)
    })
    this.ready = true
    // Someone who only tried to enter also leaves tables behind, and the alarm has to come back to
    // delete them.
    if (isNew) this.alarms.schedule(Date.now() + this.limits.sweepMs)
  }

  private get blocks(): Block[] {
    return [...(this.doc ? [this.doc] : []), ...this.conversations.values()]
  }

  private make(name: Name, n: number): Block {
    const conversation = conversationOf(name)
    if (conversation === null) {
      this.doc = new Doc(this.host, n)
      return this.doc
    }
    const made = new Conversation(this.host, conversation, n)
    this.conversations.set(conversation, made)
    return made
  }

  private find(name: Name): Block | null {
    const conversation = conversationOf(name)
    return (
      (conversation === null
        ? this.doc
        : this.conversations.get(conversation)) ?? null
    )
  }

  /** The block, loaded or not, or `null` if the room already has too many conversations in use. */
  private blockOf(name: Name): Block | null {
    const known = this.find(name)
    if (known) return known
    if (
      name !== DOC &&
      this.conversations.size >= MAX_CONVERSATIONS &&
      !this.makeRoom()
    )
      return null
    return this.make(name, this.nextNumber++)
  }

  // The conversation that has been idle the longest gives way to the new one: everything it had is
  // in the API.
  private makeRoom(): boolean {
    const idle = [...this.conversations.values()].filter(
      (f) => f.isDead || f.isIdle,
    )
    if (!idle.length) return false
    this.remove(idle.reduce((a, b) => (b.idleSince < a.idleSince ? b : a)))
    return true
  }

  private open(ws: WebSocket, name: Name, opening: Opening | null) {
    const who = this.who(ws)
    if (!who) return
    if (!this.upstream) return this.shut([ws], name, "disabled")
    // Whoever does not read leaves here, and that may be this very connection. Whoever reads waits
    // for their place.
    if (this.mustWait(who)) this.dropLate()
    if (!this.who(ws)) return
    const block = this.hasRoomFor(ws, who, name) ? this.blockOf(name) : null
    if (!block) return this.shut([ws], name, "limited")
    block.expect(ws, opening)
    if (block.loaded) return void this.enter(ws, block)
    if (block.busy) return
    this.owe(personOf(who), LOAD_COST)
    void this.bring(block)
  }

  // Whoever has not read what they received waits: the next open would stay in the memory of the
  // room.
  private enter(ws: WebSocket, block: Block): boolean {
    const who = this.who(ws)
    if (!who) return false
    if (this.mustWait(who)) {
      this.lookAgain()
      return false
    }
    const before = this.sentTo(who)
    this.guard(ws, who, () => block.join(ws, who))
    this.owe(personOf(who), READING_COST * (this.sentTo(who) - before))
    return true
  }

  // With someone waiting the room cannot sleep: it would forget them. And a connection that holds
  // the place and does not read leaves here.
  private lookAgain() {
    this.looking ??= setTimeout(() => {
      this.looking = null
      this.dropLate()
      this.caughtUp()
      this.giveUp()
    }, WAITING_MS)
  }

  // It does not stay awake forever for someone who does not prove they read: they can ask again
  // later.
  private giveUp() {
    const time = Date.now() - this.limits.maxWaitMs
    for (const block of this.blocks)
      if (block.loaded)
        this.turnDown(block, block.expectedBefore(time), "limited")
  }

  protected override caughtUp(person?: string) {
    const waited = this.blocks.filter((b) => b.loaded && b.expected.length)
    if (!waited.length) return
    const all = person ? this.connectionsOf(person) : this.sockets()
    for (const ws of all) {
      const asked = waited.filter((block) => block.expects(ws))
      for (const block of asked) if (!this.enter(ws, block)) break
    }
  }

  private hasRoomFor(ws: WebSocket, { conversations = [] }: Badge, name: Name) {
    if (name === DOC) return true
    const coming = this.blocks.filter((b) => b !== this.doc && b.expects(ws))
    // Opening again one that is already open, or on its way, does not take another place.
    const all = new Set([
      ...conversations.map(conversationBlock),
      ...coming.map((b) => b.name),
    ])
    return all.has(name) || all.size < MAX_CONVERSATIONS_OPEN
  }

  /** Loads a block and lets in whoever waits for it. Returns why it did not open, or `null`. */
  private async bring(block: Block): Promise<OpenRefusal | null> {
    try {
      await block.load()
    } catch (e) {
      const why = e instanceof NotFound ? "not_found" : "unavailable"
      this.dismissAll(block, why)
      return why
    }
    for (const ws of block.expected) this.enter(ws, block)
    return null
  }

  /** Takes everyone out of a block, and says why. They stay in the room. */
  private dismissAll(block: Block, code: OpenRefusal): number {
    const all = [...block.members.keys(), ...block.expected]
    this.turnDown(block, all, code)
    return all.length
  }

  private turnDown(block: Block, all: WebSocket[], code: OpenRefusal) {
    for (const ws of all) {
      const who = this.who(ws)
      if (who) block.leave(ws, who)
    }
    this.shut(all, block.name, code)
  }

  private shut(list: WebSocket[], block: Name, code: OpenRefusal) {
    const frame: ShutFrame = { t: "shut", block, code }
    for (const ws of list) {
      const who = this.who(ws)
      if (who) this.send(ws, who, JSON.stringify(frame))
    }
  }

  private remove(block: Block) {
    const conversation = conversationOf(block.name)
    if (block.loaded)
      this.ctx.storage.transactionSync(() => {
        this.carry(block.spentToday)
        block.clear()
      })
    block.die()
    if (conversation === null) this.doc = null
    else this.conversations.delete(conversation)
  }

  // What a block that left wrote today still counts: without this, switching conversations would
  // reset the limit of the day.
  private carry(bytes: number) {
    if (!bytes) return
    const today = Math.floor(Date.now() / DAY)
    this.meta.set("spent", JSON.stringify([today, this.carried() + bytes]))
  }

  private carried(): number {
    const [day, bytes] = JSON.parse(this.meta.get("spent", "[0,0]"))
    return day === Math.floor(Date.now() / DAY) ? bytes : 0
  }

  /** The API deleted this block. Whoever has it open is told, and stays in the room. */
  private eraseBlock(name: Name): number {
    const block = this.find(name)
    if (!block) return 0
    const closed = this.dismissAll(block, "not_found")
    this.remove(block)
    // The answers that left with it make slots for the other conversations.
    this.advance()
    this.telemetry.info("erase", { block: name, closed })
    return closed
  }

  protected override admit(request: Request, claims: Admission): Response {
    this.prepare()
    this.touch()
    return super.admit(request, claims)
  }

  protected override opened(ws: WebSocket, _who: Badge, request: Request) {
    const { searchParams } = new URL(request.url)
    const doc = searchParams.get("doc")
    if (doc !== null) this.open(ws, DOC, this.openingIn(bytesOf(doc)))
    for (const conversation of searchParams.getAll(CONVERSATION_QUERY)) {
      if (!isName(conversation)) throw new Malformed("not a conversation")
      this.open(ws, conversationBlock(conversation), null)
    }
  }

  private openingIn(bytes: Uint8Array): Opening {
    const message = readDoc(bytes)
    const opening = message && openingOf(message)
    if (!opening) throw new Malformed("not an opening")
    return opening
  }

  protected override closed(ws: WebSocket, who: Badge) {
    const coming = this.blocks.filter((b) => b.expects(ws))
    for (const block of [...this.openTo(who), ...coming]) block.leave(ws, who)
  }

  // The last one to leave brings the alarm forward: the alarm is what starts counting the time to
  // go cold.
  protected override emptied() {
    if (this.blocks.length) this.wakeIn(SETTLE_MS)
  }

  protected override flush() {
    for (const block of this.blocks) block.flush()
  }

  // Without waiting for the delivery: a slow API does not hold back what could already be saved.
  private flushDue() {
    const now = Date.now()
    for (const block of this.blocks)
      if ((block.flushAt ?? Infinity) <= now) block.flush()
  }

  protected override cut(names: Set<string>, at: number) {
    for (const block of this.blocks) block.cut(names, at)
    this.advance()
  }

  protected override received(ws: WebSocket, who: Badge, frame: Frame) {
    if (frame instanceof Uint8Array) return this.receivedDoc(ws, who, frame)
    const { t, block } = frame
    if (t === "open") {
      // An open of the doc also needs what the connection already has, and that goes in the binary
      // message.
      if (!isBlock(block) || block === DOC)
        throw new Malformed("not a conversation")
      return this.open(ws, block, null)
    }
    if (t === "close") {
      if (!isBlock(block)) throw new Malformed("not a block")
      return this.find(block)?.leave(ws, who)
    }
    if (t === "save") {
      if (this.doc?.members.has(ws)) this.doc.flush()
      return
    }
    if (!WRITES.has(t)) return
    if (who.level !== "write")
      return this.drop(ws, Close.forbidden, "read only")
    if (t === "event") return this.heard(ws, who, frame)
    if (t === "field") {
      const field = fieldOf(frame)
      if (!field) throw new Malformed("not a field")
      if (this.doc?.members.has(ws)) this.doc.plant(ws, who, field)
      return
    }
    if (!isName(frame.conversation)) throw new Malformed("not a conversation")
    const conversation = this.conversations.get(frame.conversation)
    if (conversation?.members.has(ws)) conversation.received(ws, who, frame)
  }

  private receivedDoc(ws: WebSocket, who: Badge, frame: Uint8Array) {
    const message = readDoc(frame)
    if (message?.t === "open") return this.open(ws, DOC, this.openingIn(frame))
    if (message && this.doc?.members.has(ws))
      this.doc.received(ws, who, message)
  }

  private heard(ws: WebSocket, { id }: Badge, frame: Record<string, unknown>) {
    const event = eventOf(frame)
    if (!event) throw new Malformed("not an event")
    this.pass(event, id, ws)
  }

  private pass(
    { event, to = ["*"] }: RoomEvent,
    from: string | null,
    except?: WebSocket,
  ) {
    const frame: HeardFrame = { t: "event", event, from }
    const text = JSON.stringify(frame)
    if (to.includes("*")) return this.broadcast(text, except)
    // A connection has more than one name, and gets the event only once.
    const reached = new Set(to.flatMap((name) => this.connectionsOf(name)))
    for (const ws of reached) {
      const who = ws === except ? null : this.who(ws)
      if (who) this.send(ws, who, text)
    }
  }

  private advance(first?: () => void) {
    const conversations = [...this.conversations.values()]
    const opened = openNext(conversations)
    first?.()
    for (const { conversation, answer } of opened) conversation.start(answer)
    for (const conversation of conversations) conversation.showQueue()
  }

  private dayLimit(): number {
    return this.limits.maxDayBytes
  }

  private spentToday(): number {
    const spent = this.blocks.reduce((sum, b) => sum + b.spentToday, 0)
    return spent + this.carried()
  }

  // Writing and deleting in a loop does not make the room bigger, but fills its disk and the disk
  // of the database, which keeps the whole log.
  private dayIsFull(bytes: number): boolean {
    const used = this.spentToday()
    const isFull = used + bytes > this.dayLimit()
    const today = Math.floor(Date.now() / DAY)
    // Once a day: repeated on every refusal, the line would hide another room's error.
    if (isFull && this.dayFullSaid !== today) {
      this.dayFullSaid = today
      this.telemetry.error("day-full", { used })
    }
    return isFull
  }

  // A setAlarm next to the edit holds the broadcast until the scheduler answers. If the room
  // crashes before it, the alarm of the sweep covers it.
  private wakeIn(ms: number) {
    if (this.waking !== null) {
      this.waking = Math.min(this.waking, ms)
      return
    }
    this.waking = ms
    setTimeout(() => {
      const wait = this.waking ?? ms
      this.waking = null
      // Deleted in the meantime, the room has nothing left to wake for.
      if (!this.ready) return
      this.standIn()
      this.alarms.schedule(Date.now() + wait)
    }, 0)
  }

  // A timer in place of the late alarm would keep the room awake. Whoever already woke it stands in
  // for the alarm, for free.
  private standIn() {
    const ms = this.alarms.lateMs
    if (!ms || this.round) return
    this.telemetry.measure("alarm-late", { ms })
    this.ctx.waitUntil(this.alarm())
  }

  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    super.webSocketMessage(ws, raw)
    // A late alarm does not hold back what should already be saved.
    this.flushDue()
    // If this came first, the sweep could close this connection with its message still in hand.
    this.standIn()
  }

  override webSocketClose(ws: WebSocket, code: number) {
    this.standIn()
    super.webSocketClose(ws, code)
  }

  /** The alarm, or whoever stood in for it. Both at the same time do the work only once. */
  override async alarm(ring?: AlarmInvocationInfo) {
    this.alarms.fired(ring?.scheduledTime)
    this.round ??= this.goRound().finally(() => {
      this.round = null
    })
    await this.round
  }

  // An alarm that throws is retried only 6 times: this one catches its own error and reschedules
  // itself.
  private async goRound() {
    if (!this.ready) return
    try {
      this.tidy()
      await this.work()
      if (!(await this.expire())) this.plan()
    } catch (e) {
      this.telemetry.error("alarm-failed", { error: causeOf(e) })
      this.alarms.schedule(Date.now() + this.limits.sweepMs)
    }
  }

  // A sweep that fails must not hold back the delivery.
  private tidy() {
    try {
      this.sweep()
      this.advance()
      this.gauge()
    } catch (e) {
      this.telemetry.error("sweep-failed", { error: causeOf(e) })
    }
  }

  protected override sweep() {
    super.sweep()
    for (const block of this.blocks) {
      if (block.isDead) this.remove(block)
      if (!block.loaded) continue
      block.sweep()
      if (block === this.doc || !block.isIdle) continue
      const kept = block.isEmpty ? this.limits.sweepMs : this.ttlOf(block)
      if (block.idleSince + kept < Date.now()) this.remove(block)
    }
    // A closed connection that is finally gone also makes way for whoever waits.
    this.caughtUp()
  }

  private ttlOf({ ttlMs }: Block): number {
    return ttlOf(this.room, ttlMs)
  }

  private gauge() {
    const count = this.sockets().length
    for (const { outbox } of this.blocks) outbox.warnIfLate()
    const age = Math.max(0, ...this.blocks.map((b) => b.outbox.age))
    if (count || age) this.telemetry.measure("gauge", { count, age })
  }

  // There is only one alarm at a time. While the API is slow with one block, the others keep their
  // own pace.
  private async work() {
    const stop = Date.now() + this.limits.sweepMs
    const working = new Map<Block, Promise<unknown>>()
    while (true) {
      this.flushDue()
      const now = Date.now()
      // Whoever has waited the longest goes first: in a fixed order, a slow API would never get to
      // the last ones.
      const due = this.blocks
        .filter((b) => b.loaded && !working.has(b) && b.dueAt <= now)
        .sort((a, b) => a.dueAt - b.dueAt)
      const free = now < stop ? DELIVERIES_AT_ONCE - working.size : 0
      for (const b of due.slice(0, free))
        working.set(
          b,
          b.work().finally(() => working.delete(b)),
        )
      if (!working.size) return
      const look = scheduler.wait(LOOK_AGAIN_MS)
      await Promise.race([...working.values(), look])
      // Also while waiting for the last deliveries: an agent whose time is up leaves without them.
      this.guests.prune()
    }
  }

  private get isActive(): boolean {
    return this.sockets().length > 0 || this.blocks.some((b) => b.busy)
  }

  private get isPending(): boolean {
    return this.blocks.some((b) => b.outbox.pending > 0 || b.flushAt !== null)
  }

  private plan() {
    if (!this.ready) return
    const now = Date.now()
    const loaded = this.blocks.filter((b) => b.loaded)
    const all = loaded.flatMap((b) => b.nextAt(now) ?? [])
    const { nextAt } = this.guests
    if (nextAt) all.push(Math.max(nextAt, now + LOOK_AGAIN_MS))
    if (this.isActive) all.push(now + this.limits.sweepMs)
    else if (!this.isPending) all.push(this.expiresAt())
    if (all.length) this.alarms.schedule(Math.min(...all))
  }

  private expiresAt(): number {
    const loaded = this.blocks.filter((b) => b.loaded)
    const held = loaded.map((b) => b.keptUntil())
    const ttl = Math.max(0, ...loaded.map((b) => this.ttlOf(b)))
    const idle = loaded.length ? this.idleSince() + ttl : 0
    const { lastAt } = this.guests
    return Math.max(this.gate.heldUntil(), lastAt, idle, ...held)
  }

  private idleSince(): number {
    const since = this.meta.get("idle", 0)
    if (since) return since
    this.meta.set("idle", Date.now())
    return Date.now()
  }

  private touch() {
    if (this.meta.get("idle", 0)) this.meta.set("idle", 0)
  }

  private async expire(force = false): Promise<boolean> {
    // The caller waited for a delivery, and someone else may have deleted the room in the meantime.
    if (!this.ready) return true
    if (this.isActive || this.isPending) return false
    const at = force ? this.gate.kicksHeldUntil() : this.expiresAt()
    if (at > Date.now()) return false
    await this.wipe()
    return true
  }

  private async wipe() {
    for (const block of this.blocks) block.die()
    this.doc = null
    this.conversations.clear()
    this.guests.forget()
    this.ready = false
    this.dayFullSaid = 0
    this.alarms.forget()
    await this.ctx.storage.deleteAll()
  }

  // The API deleted the content, and what is left to deliver goes with it. Only the memory of the
  // door stays, for the life of a ticket.
  private async erase(at: number): Promise<number> {
    const closed = this.sockets().length
    this.kick({ who: ["*"], at })
    // Whoever entered with a later time leaves too: the room they would write to is gone from the
    // database.
    this.dropAll(this.sockets(), Close.kicked, "erased")
    const restoreGate = this.gate.carry()
    await this.wipe()
    this.prepare()
    restoreGate()
    this.alarms.schedule(this.gate.heldUntil())
    this.telemetry.info("erase", { closed })
    return closed
  }

  // It counts before the room exists: with the API down, a lost kick would let the old ticket in.
  protected override kick(kick: Pick<Kick, "who" | "at">): number {
    this.prepare()
    return super.kick(kick)
  }

  // A deleted room may still have the connection of someone who ignores the close.
  protected override ban(person: string) {
    this.prepare()
    super.ban(person)
    // Setting the alarm during a delivery cancels its retry: set too far away, the retry would wait
    // out the whole ban.
    const sweep = Date.now() + this.limits.sweepMs
    this.alarms.schedule(Math.min(this.gate.heldUntil(), sweep))
  }

  /**
   * Whether there is nobody here and nothing kept. Only then can whoever keeps the room forget
   * it.
   */
  isCold(): boolean {
    return !this.ready && !this.sockets().length
  }

  // What it throws becomes `unavailable` in the Worker.
  override async fetch(request: Request): Promise<Response> {
    this.standIn()
    const action = new URL(request.url).pathname.slice(1)
    this.room ||= request.headers.get(Header.room) ?? ""
    const body = await request.text()
    if (action !== "connect") return this.perform(action, JSON.parse(body))
    const claims = request.headers.get(Header.claims) ?? ""
    return this.admit(request, JSON.parse(decodeURIComponent(claims)))
  }

  /** A request from the API. Whoever signed it was already checked. */
  private async perform(
    action: string,
    asked: Record<string, unknown>,
  ): Promise<Response> {
    if (action === "kick")
      return Response.json({ closed: this.kick(asked as unknown as Kick) })
    if (action === "erase") return this.eraseAsked(asked)
    if (action === "info") return Response.json(await this.describe())
    if (action === "event") {
      const event = eventOf(asked)
      if (!event) return refusal("bad_request")
      this.pass(event, null)
      return ok()
    }
    if (action === "resume") return this.resume(asked.block)
    if (action === "state") return this.state(asked.block)
    if (action === "presence") return this.setPresence(presenceOf(asked))
    if (action === "people") return Response.json(this.peopleState())
    if (action === "message") return this.message(messageCallOf(asked))
    if (action === "edit") return this.edit(editOf(asked))
    if (action === "editor") return this.setEditor(asked.editor)
    if (action === "agents") return this.setAgents(asked)
    if (action === "history") return this.history(historyOf(asked))
    if (action === "expire") return this.expireNow()
    if (action !== "abort") return refusal("not_found")
    const conversations = [...this.conversations.values()]
    if (
      asked.resumable &&
      !conversations.every((conversation) => conversation.isResumable)
    )
      return refusal("conflict")
    this.ctx.abort("debug abort")
    return ok()
  }

  // The upstream deletes first. If that fails, the room stays whole, and the call is repeated. What
  // the room delivers in between comes back as deleted.
  private async eraseAsked({ at, block }: Record<string, unknown>) {
    if (block !== undefined && !isBlock(block)) return refusal("bad_request")
    const time = block ? Date.now() : (at as number)
    await this.upstream?.erase?.(time, block)
    const closed = block ? this.eraseBlock(block) : await this.erase(time)
    return Response.json({ closed })
  }

  /** A block ready for a request from the API, or why not. */
  private async use(name: Name): Promise<Block | CallRefusal> {
    if (!this.upstream) return "disabled"
    this.prepare()
    const block = this.blockOf(name)
    if (!block) return "limited"
    return (await this.bring(block)) ?? block
  }

  private async state(name: unknown): Promise<Response> {
    if (!isBlock(name)) return refusal("bad_request")
    const block = await this.use(name)
    return typeof block === "string"
      ? refusal(block)
      : Response.json(block.state())
  }

  // This does not count as use of the room: an agent that only shows itself does not keep the doc
  // of the room.
  private setPresence(call: PresenceCall | null): Response {
    if (!call) return refusal("bad_request")
    const { actor: sub, by, iat, ttlMs } = call
    if (!ttlMs) {
      const wasLast = this.guests.hide(call) && !this.sockets().length
      if (wasLast) this.wakeIn(SETTLE_MS)
      return ok()
    }
    this.prepare()
    const stale = this.isStale({ sub, by }, iat)
    if (stale) return refusal(stale)
    if (!this.charge(by, jsonChars(call))) return refusal("limited")
    const why = this.guests.show(call)
    if (why) return refusal(why)
    // A distant alarm would take the place of the retry of a delivery, if the room crashed now.
    this.wakeIn(Math.min(ttlMs, this.limits.sweepMs))
    return ok()
  }

  private peopleState(): PeopleState {
    return { people: this.people() }
  }

  private async message(call: MessageCall | null): Promise<Response> {
    if (!call) return refusal("bad_request")
    const conversation = await this.use(conversationBlock(call.conversation))
    if (typeof conversation === "string") return refusal(conversation)
    this.touch()
    return (conversation as Conversation).message(call)
  }

  private async edit(call: EditCall | null): Promise<Response> {
    if (!call) return refusal("bad_request")
    const doc = await this.use(DOC)
    if (typeof doc === "string") return refusal(doc)
    this.touch()
    return (doc as Doc).edit(call)
  }

  private async setEditor(editor: unknown): Promise<Response> {
    if (!isEditor(editor)) return refusal("bad_request")
    const doc = await this.use(DOC)
    if (typeof doc === "string") return refusal(doc)
    ;(doc as Doc).setEditor(editor)
    return Response.json({ editor })
  }

  private async setAgents(asked: Record<string, unknown>): Promise<Response> {
    const { conversation: name } = asked
    const agents = agentsOf(asked.agents)
    if (!isName(name) || !agents) return refusal("bad_request")
    const conversation = await this.use(conversationBlock(name))
    if (typeof conversation === "string") return refusal(conversation)
    await this.upstream?.setAgents?.(name, agents)
    // If it left the room, the conversation comes back with the agents that were already kept.
    if (conversation.alive) (conversation as Conversation).setAgents(agents)
    return Response.json({ agents })
  }

  private async history(call: HistoryCall | null): Promise<Response> {
    if (!call) return refusal("bad_request")
    const { upstream } = this
    if (!upstream?.history) return refusal("disabled")
    const { conversation, before, max } = call
    const hot = this.conversations.get(conversation)
    // This is also part of the conversation, and does not wait for the delivery, which may be
    // stopped.
    const { messages: fresh, isWhole } = hot?.loaded
      ? hot.undelivered(max, before)
      : { messages: [], isWhole: true }
    const left = isWhole ? max - fresh.length : 0
    const from = fresh[0]?.seq ?? before
    const older = left ? await upstream.history(conversation, from, left) : []
    const answer: HistoryAnswer = { messages: [...older, ...fresh] }
    return Response.json(answer)
  }

  private resume(name: unknown): Response {
    if (name !== undefined && !isBlock(name)) return refusal("bad_request")
    const some = this.blocks.filter((b) => !name || b.name === name)
    for (const block of some) if (block.loaded) block.outbox.resume()
    if (some.length) this.wakeIn(0)
    return ok()
  }

  private async expireNow(): Promise<Response> {
    if (!this.ready) return Response.json({ expired: true, pending: 0 })
    this.flush()
    const loaded = this.blocks.filter((b) => b.loaded)
    await Promise.all(loaded.map((b) => b.outbox.drain(true)))
    const pending = loaded.reduce((sum, b) => sum + b.outbox.pending, 0)
    return Response.json({ expired: await this.expire(true), pending })
  }

  private async describe(): Promise<Record<string, unknown>> {
    // An object does not change cities while it lives: asking once is enough.
    this.colo ??= coloHere()
    const colo = await this.colo
    return {
      room: this.room,
      mode: modeOf(this.config, this.room),
      version: this.config.version,
      bootedAt: this.bootedAt,
      connections: this.sockets().length,
      lingering: this.ctx.getWebSockets().length - this.sockets().length,
      colo,
      bytes: this.ctx.storage.sql.databaseSize,
      blocks: Object.fromEntries(this.blocks.map((b) => [b.name, b.info()])),
    }
  }
}
