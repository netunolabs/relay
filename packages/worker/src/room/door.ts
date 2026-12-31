import { DurableObject } from "cloudflare:workers"
import {
  CLOCK_SKEW_MS,
  Close,
  type Here,
  type HereFrame,
  type Identity,
  type InitFrame,
  type Kick,
  type Level,
  MARK,
  MAX_KIT_CHARS,
  MAX_STATE_CHARS,
  MAX_TICKET_MS,
  namesOf,
  PING,
  PONG,
  personOf,
  SUBPROTOCOL,
} from "@netunolabs/relay-contract"
import { type Admission, isAccepted } from "@netunolabs/relay-contract/ticket"
import { type Config, configOf } from "../config.ts"
import type { Note } from "../doc/note.ts"
import type { Env } from "../env.ts"
import { AGE, type RoomLimits } from "../limits.ts"
import { causeOf, Telemetry } from "../telemetry.ts"
import { Alarms } from "./alarms.ts"
import { Flow } from "./flow.ts"
import { Gate } from "./gate.ts"
import { Guests } from "./guests.ts"
import { Meter } from "./meter.ts"
import { Presence } from "./presence.ts"

/**
 * The headers between the Worker and the room. None comes from outside: the Worker builds the
 * request.
 */
export const Header = {
  room: "x-realtime-room",
  claims: "x-realtime-claims",
  refused: "x-realtime-close",
} as const

/**
 * The badge of a connection. It goes in the WebSocket attachment, which survives the room's
 * sleep.
 */
export interface Badge extends Identity {
  id: string
  kid: string
  name: string
  level: Level
  iat: number
  since: number
  until: number
  /** The highest editor version the API recognizes, if it said one. */
  maxEditor?: number
  /** In JSON: as a value, a list of numbers would not fit in the 16 KB of the attachment. */
  state: string | null
  kit: string | null
  /** What the doc remembers about this connection, if it opened the doc. */
  doc?: Note
  /** The conversations it opened. */
  conversations?: string[]
}

/** What is left of a closed connection that has not gone away yet. */
interface Gone {
  gone: string
  id: string
}

export type Frame = Uint8Array | Record<string, unknown>

/** An open connection, and the id that holds what it has not read yet. */
interface Reader {
  ws: WebSocket
  id: string
}

const MAX_TEXT = 64_000
const MAX_BEHIND = 1_000_000
const MAX_STRAYS = 1_000
const STRAYS_MS = 60_000
const ABORT_EVERY_MS = 60_000
const FLOOD_OUT_MS = 600_000

/** What came from outside cannot be read. Any other error is the room's, and not the sender's. */
export class Malformed extends Error {}

const encoder = new TextEncoder()

const lengthOf = (raw: string | ArrayBuffer) =>
  typeof raw === "string" ? raw.length : raw.byteLength

/** What it takes on the network and in memory: a character can have 3 bytes. */
const sizeOf = (frame: string | Uint8Array) =>
  typeof frame === "string"
    ? encoder.encode(frame).byteLength
    : frame.byteLength

function frameOf(raw: string | ArrayBuffer): Frame {
  if (typeof raw !== "string") return new Uint8Array(raw)
  let frame: unknown
  try {
    frame = JSON.parse(raw)
  } catch {
    throw new Malformed("not JSON")
  }
  if (typeof frame !== "object" || frame === null || Array.isArray(frame))
    throw new Malformed("not an object")
  return frame as Record<string, unknown>
}

const parsed = (json: string | null): unknown =>
  json === null ? null : JSON.parse(json)

const isHere = (frame: Frame): frame is HereFrame & Record<string, unknown> =>
  !(frame instanceof Uint8Array) && frame.t === "here"

/** The door, the presence and the limits. What the room keeps is in its blocks. */
export abstract class Door extends DurableObject<Env> {
  protected room: string
  protected readonly bootedAt = Date.now()
  protected readonly gate: Gate
  /** Who is here without a connection. */
  protected readonly guests: Guests
  protected readonly alarms: Alarms
  protected readonly telemetry: Telemetry
  private readonly presence: Presence
  private readonly meter: Meter
  private readonly flow = new Flow()
  private readonly strays = new Map<string, { count: number; since: number }>()
  private restarting = false

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.room = ctx.id.name ?? ""
    this.gate = new Gate(ctx.storage.sql)
    this.alarms = new Alarms(ctx.storage)
    this.telemetry = new Telemetry(env, () => this.room)
    this.presence = new Presence(
      {
        people: () => this.people(),
        broadcast: (frame) => this.broadcast(frame),
      },
      this.limits.frameMs,
    )
    this.guests = new Guests(ctx.storage.sql, (id) => this.presence.touch(id))
    this.meter = new Meter({
      messages: this.limits.messagesPerS,
      bytes: this.limits.bytesPerS,
    })
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
  }

  protected get config(): Config {
    return configOf(this.env)
  }

  protected get limits(): RoomLimits {
    return this.config.limits
  }

  /** A message that is not for the door. */
  protected abstract received(ws: WebSocket, who: Badge, frame: Frame): void
  /** It has entered, and already got who is here. */
  protected abstract opened(ws: WebSocket, who: Badge, request: Request): void
  /**
   * Someone read or left: tries again what their connections, or all of them, were waiting to
   * open.
   */
  protected abstract caughtUp(person?: string): void
  /** A connection left, with the badge it had. */
  protected abstract closed(ws: WebSocket, who: Badge): void
  /** Stops what these names had in progress up to this time. */
  protected abstract cut(names: Set<string>, at: number): void
  protected abstract emptied(): void
  /** Saves now what the blocks only have in memory. */
  protected abstract flush(): void

  // A lost presence is covered by the next one. A lost edit would leave the person's screen
  // different from ours.
  protected skippable(frame: Frame): boolean {
    return isHere(frame)
  }

  protected who(ws: WebSocket): Badge | null {
    const saved = this.saved(ws)
    return saved && !("gone" in saved) ? saved : null
  }

  // Closed in the middle of a message, the connection has already lost its badge: writing it back
  // would let it write after a kick.
  protected remember(ws: WebSocket, who: Badge) {
    if (this.who(ws)) ws.serializeAttachment(who)
  }

  private saved(ws: WebSocket): Badge | Gone | null {
    return ws.deserializeAttachment() as Badge | Gone | null
  }

  protected sockets(): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws.readyState === WebSocket.OPEN)
  }

  // In order of arrival, which is not the runtime's order: the name of a person is the one of their
  // last connection.
  protected people(): Here[] {
    const badges = this.sockets().flatMap((ws) => this.who(ws) ?? [])
    badges.sort((a, b) => a.since - b.since)
    const people = badges.map((who) => {
      const { id, sub, by, name, level } = who
      const [state, kit] = [parsed(who.state), parsed(who.kit)]
      const known = { id, actor: sub, ...(by ? { by } : {}), name, level }
      return { ...known, state, kit }
    })
    return [...people, ...this.guests.list()]
  }

  /** Charges a person for what arrived on their behalf through the API. */
  protected charge(person: string, bytes: number): boolean {
    return this.meter.take(person, bytes) === null
  }

  /** Charges the work that a small message caused the room, as if it were bytes. */
  protected owe(person: string, work: number) {
    this.meter.owe(person, work)
  }

  // All in one step, with no wait: a kick in the middle would let in someone it had cut off.
  protected admit(request: Request, claims: Admission): Response {
    if (claims.exp <= Date.now())
      return this.refuse(Close.bad_ticket, "expired")
    // During a deploy, an old Worker still accepts the removed key and forwards whoever entered
    // with it.
    if (!isAccepted(this.config.ticketKeys, claims.kid, claims.room))
      return this.refuse(Close.bad_ticket, "key removed")
    if (this.gate.isKicked(namesOf(claims), claims.iat))
      return this.refuse(Close.kicked, "revoked")
    const person = personOf(claims)
    if (this.gate.isSpent(`flood:${person}`))
      return this.refuse(Close.limited, "flooding")
    // Without this, reconnecting with blocks in the URL would open everything again without paying.
    if (this.meter.isOut(person))
      return this.refuse(Close.limited, "too many bytes")
    const crowded = this.crowded(person)
    if (crowded) return this.refuse(Close.limited, crowded)
    if (!this.gate.spend(claims.jti, claims.exp + CLOCK_SKEW_MS))
      return this.refuse(Close.bad_ticket, "ticket already used")
    return this.attach(request, claims)
  }

  // The API read the permission at `iat`. The room remembers a kick only for the life of a ticket,
  // and an older read would get past it.
  protected isStale(who: Identity, iat: number): "expired" | "revoked" | null {
    if (iat < Date.now() - MAX_TICKET_MS) return "expired"
    return this.gate.isKicked(namesOf(who), iat) ? "revoked" : null
  }

  private crowded(person: string): string | null {
    const all = this.ctx.getWebSockets(person)
    const open = this.connectionsOf(person)
    const max = this.limits.maxConnections
    if (open.length >= max || all.length >= 3 * max)
      return "too many connections"
    return this.isNotReading(person) ? "not reading" : null
  }

  // Nobody had time to read what went out after this, as when several tabs come back at once. More
  // to receive gives more time: 5 s, plus 1 s per 500 KB.
  private lateAt(owed: number): number {
    const spare = this.limits.readMs
    return Date.now() - spare * (1 + owed / 2_500_000)
  }

  private isBehind(id: string): boolean {
    return this.flow.owed(id) > MAX_BEHIND
  }

  /**
   * Whether it, or the same person on another connection, still has too much to read to receive
   * something big.
   */
  protected mustWait(who: Badge): boolean {
    return this.isBehind(who.id) || this.owesTooMuch(personOf(who))
  }

  // Closed ones that do not answer also take memory. Their limit is higher: a network that went
  // down leaves several behind.
  private owesTooMuch(person: string, by?: number): boolean {
    const { maxOwedBytes } = this.limits
    const all = this.ctx.getWebSockets(person)
    return (
      this.owedBy(this.connectionsOf(person), by) > maxOwedBytes ||
      this.owedBy(all) > 3 * maxOwedBytes
    )
  }

  /** How much already went out to this connection, in bytes. */
  protected sentTo({ id }: Badge): number {
    return this.flow.sentTo(id)
  }

  /** This person does not read what they receive, even after the late connections leave. */
  private isNotReading(person: string): boolean {
    const owed = () => this.owedBy(this.connectionsOf(person))
    const isOver = () => this.owesTooMuch(person, this.lateAt(owed()))
    if (isOver()) this.checkReaders()
    return isOver()
  }

  private owedBy(list: WebSocket[], by?: number): number {
    return list.reduce(
      (sum, ws) => sum + this.flow.owed(this.saved(ws)?.id ?? "", by),
      0,
    )
  }

  protected connectionsOf(name: string): WebSocket[] {
    return this.ctx
      .getWebSockets(name)
      .filter((ws) => ws.readyState === WebSocket.OPEN)
  }

  private attach(request: Request, claims: Admission): Response {
    const { sub, by, sid, kid, name, level, iat, editor } = claims
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server, namesOf(claims))
    const since = Date.now()
    // The random pick spreads out the return of people who entered together.
    const part = AGE.least + Math.random() * (AGE.most - AGE.least)
    const age = this.limits.maxAgeMs * part
    const who: Badge = {
      id: crypto.randomUUID().slice(0, 8),
      sub,
      ...(by ? { by } : {}),
      ...(sid ? { sid } : {}),
      kid,
      name,
      level,
      iat,
      since,
      until: since + age,
      ...(editor === undefined ? {} : { maxEditor: editor }),
      state: null,
      kit: null,
    }
    server.serializeAttachment(who)
    this.alarms.schedule(since + this.limits.sweepMs)
    this.guard(server, who, () => this.greet(server, who, request))
    this.telemetry.measure("admit", {
      outcome: "open",
      count: this.sockets().length,
    })
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "sec-websocket-protocol": SUBPROTOCOL },
    })
  }

  private greet(ws: WebSocket, who: Badge, request: Request) {
    const { id: me, level } = who
    const init: InitFrame = { t: "init", me, level, people: this.people() }
    this.send(ws, who, JSON.stringify(init))
    this.opened(ws, who, request)
    this.presence.touch(me)
  }

  // Whoever sends something malformed is stopped for good. An error of ours passes on its own, and
  // the person comes back.
  protected guard(ws: WebSocket, who: Badge, work: () => void) {
    try {
      work()
    } catch (e) {
      const fields = { actor: who.sub, error: causeOf(e) }
      if (e instanceof Malformed) {
        this.telemetry.warn("bad-message", fields)
        return this.drop(ws, Close.bad_message, "bad message")
      }
      this.telemetry.error("room-failed", fields)
      this.drop(ws, Close.unavailable, "room failed")
    }
  }

  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const who = this.who(ws)
    if (!who) return this.ignore(ws)
    const over = this.meter.take(personOf(who), lengthOf(raw))
    if (over === "bytes") return this.drop(ws, Close.limited, "too many bytes")
    // The room is the one that asked for the mark: returning it must not cut off someone who only
    // went over the rate.
    if (typeof raw === "string" && raw.startsWith(MARK)) {
      if (this.flow.read(who.id, raw)) this.caughtUp(personOf(who))
      return
    }
    // Parsing 8 MB of JSON freezes the room for seconds and almost fills its memory.
    if (typeof raw === "string" && raw.length > MAX_TEXT)
      return this.drop(ws, Close.too_big, "frame too big")
    this.guard(ws, who, () => {
      const frame = frameOf(raw)
      if (over && this.skippable(frame)) return
      if (over) return this.drop(ws, Close.limited, "too many messages")
      if (isHere(frame)) return this.publish(ws, who, frame)
      this.received(ws, who, frame)
    })
  }

  private publish(ws: WebSocket, who: Badge, { state, kit }: HereFrame) {
    const next = { ...who }
    if (state !== undefined) next.state = JSON.stringify(state)
    if (kit !== undefined) next.kit = JSON.stringify(kit)
    const over =
      (next.state?.length ?? 0) > MAX_STATE_CHARS ||
      (next.kit?.length ?? 0) > MAX_KIT_CHARS
    if (over) return this.drop(ws, Close.too_big, "presence too big")
    this.remember(ws, next)
    this.presence.touch(who.id)
  }

  // Whoever does not answer the close keeps sending, and only a restart of the room cuts the
  // connection. The others come back on their own, but it cannot be often.
  private ignore(ws: WebSocket) {
    const { gone } = this.saved(ws) as Gone
    const now = Date.now()
    // Whoever leaves has a few messages in flight: added up over days, they would look like a
    // flood.
    const known = this.strays.get(gone)
    const recent = known && now - known.since < STRAYS_MS
    const strays = recent ? known : { count: 0, since: now }
    this.strays.set(gone, strays)
    if (++strays.count < MAX_STRAYS || this.restarting) return
    if (now - this.bootedAt < ABORT_EVERY_MS) return
    this.ban(gone)
    this.restarting = true
    this.telemetry.error("flood-after-close", { gone })
    this.flush()
    void this.ctx.storage.sync().then(() => this.ctx.abort("flood after close"))
  }

  // A restart cuts what the others were doing: whoever caused it stays out for a while, or would do
  // it every minute.
  protected ban(person: string) {
    this.gate.spend(`flood:${person}`, Date.now() + FLOOD_OUT_MS)
  }

  // The Worker is the one that closes: a connection refused here, and that did not answer, would
  // keep the room awake forever.
  protected refuse(code: number, reason: string): Response {
    this.telemetry.measure("admit", { outcome: reason })
    return new Response(null, {
      status: 403,
      headers: { [Header.refused]: `${code} ${reason}` },
    })
  }

  private tell(ws: WebSocket, frame: string | Uint8Array) {
    try {
      ws.send(frame)
    } catch {}
  }

  protected broadcast(frame: string | Uint8Array, except?: WebSocket) {
    for (const ws of this.sockets()) if (ws !== except) this.tell(ws, frame)
    // After the current message: closing a connection in the middle of it would change what its
    // handler is still reading.
    if (this.flow.toAll(sizeOf(frame)))
      queueMicrotask(() => this.checkReaders())
  }

  /** To these, and to nobody else. When they are everyone, it costs the same as a `broadcast`. */
  protected tellSome(
    some: ReadonlyMap<WebSocket, string>,
    frame: string | Uint8Array,
    except?: WebSocket,
  ) {
    const all = this.sockets()
    if (all.length === some.size && all.every((ws) => some.has(ws)))
      return this.broadcast(frame, except)
    const size = sizeOf(frame)
    let isTime = false
    for (const [ws, id] of some) {
      if (ws !== except) this.tell(ws, frame)
      isTime = this.flow.toOne(id, size) || isTime
    }
    if (isTime) queueMicrotask(() => this.checkReaders())
  }

  protected send(ws: WebSocket, { id }: Badge, frame: string | Uint8Array) {
    this.tell(ws, frame)
    if (!this.flow.toOne(id, sizeOf(frame))) return
    this.tell(ws, this.flow.mark(id))
    if (this.isBehind(id)) queueMicrotask(() => this.checkReaders())
  }

  // From time to time, each connection returns a mark. Whoever does not read, out of malice or on a
  // dead network, leaves before the room fills up.
  private checkReaders() {
    this.dropLate()
    for (const ws of this.sockets()) {
      const who = this.who(ws)
      if (who) this.tell(ws, this.flow.mark(who.id))
    }
  }

  protected dropLate() {
    const ids = this.ctx.getWebSockets().map((ws) => this.saved(ws)?.id ?? "")
    this.flow.keep(new Set(ids))
    const people = new Map<string, Reader[]>()
    for (const ws of this.sockets()) {
      const who = this.who(ws)
      if (!who) continue
      const person = personOf(who)
      people.set(person, [...(people.get(person) ?? []), { ws, id: who.id }])
    }
    const late = [...people.values()].flatMap((all) => this.lateIn(all))
    this.dropAll(late, Close.limited, "not reading")
    // After the current message: opening a block in the middle of it would change what its handler
    // is reading.
    if (late.length) queueMicrotask(() => this.caughtUp())
  }

  // Only the late ones: the computer that reads does not leave because of the phone that lost its
  // network.
  private lateIn(all: readonly Reader[]): WebSocket[] {
    const owed = (by?: number) =>
      all.reduce((sum, { id }) => sum + this.flow.owed(id, by), 0)
    const total = owed()
    const { maxOwedBytes: max } = this.limits
    const by = total > 3 * max ? undefined : this.lateAt(total)
    if (owed(by) <= max) return []
    // With many connections, each one may owe little: at least one is above the average.
    const much = Math.min(2 * Flow.STEP, max / all.length)
    return all
      .filter(({ id }) => this.flow.owed(id, by) > much)
      .map(({ ws }) => ws)
  }

  protected drop(ws: WebSocket, code: number, reason: string) {
    this.dropAll([ws], code, reason)
  }

  // They all lose the badge before the first notice: whoever leaves does not hear that the others
  // left too.
  protected dropAll(list: WebSocket[], code: number, reason: string) {
    if (!list.length) return
    // Before it loses the badge, each one still hears that what it sent is saved.
    this.flush()
    let [count, stayed] = [0, 0]
    for (const ws of list) {
      // Whoever ignores the close keeps delivering messages: without the badge, none of them
      // counts.
      const who = this.who(ws)
      if (who) {
        this.dismiss(ws, who)
        count++
        stayed += Date.now() - who.since
      }
      try {
        ws.close(code, reason)
      } catch {}
    }
    // One point for all of them: Analytics Engine takes 250 at a time, and a full room has more.
    if (count)
      this.telemetry.measure("left", {
        outcome: code,
        count,
        ms: stayed / count,
      })
    if (!this.sockets().length) this.emptied()
  }

  private dismiss(ws: WebSocket, who: Badge) {
    const gone: Gone = { gone: personOf(who), id: who.id }
    ws.serializeAttachment(gone)
    this.closed(ws, who)
    this.presence.touch(who.id)
  }

  // Whoever came back with a ticket newer than the kick stays: a kick can arrive repeated or late.
  protected kick({ who, at }: Pick<Kick, "who" | "at">): number {
    this.gate.kick(who, at)
    const names = new Set(who)
    this.guests.cut(names, at)
    this.cut(names, at)
    const all = names.has("*")
      ? this.sockets()
      : [...new Set(who.flatMap((name) => this.connectionsOf(name)))]
    const old = all.filter((ws) => (this.who(ws)?.iat ?? Infinity) <= at)
    this.dropAll(old, Close.kicked, "revoked")
    this.alarms.schedule(Date.now() + this.limits.sweepMs)
    const closed = old.length
    this.telemetry.measure("kick", { count: closed })
    this.telemetry.info("kick", { names: who.length, closed })
    return closed
  }

  // The deploy that removes a leaked key does not reach a room that sleeps: whoever entered with
  // that key leaves when the room wakes.
  protected closeRemovedKeys() {
    const { ticketKeys } = this.config
    const removed = this.sockets().filter(
      (ws) => !isAccepted(ticketKeys, this.who(ws)?.kid, this.room),
    )
    this.dropAll(removed, Close.bad_ticket, "key removed")
  }

  // A connection that vanishes without a close gives no notice: the ping that stopped coming is the
  // only sign.
  protected sweep() {
    const now = Date.now()
    const limit = now - this.limits.staleMs
    const stale: WebSocket[] = []
    const old: WebSocket[] = []
    for (const ws of this.sockets()) {
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime()
      const who = this.who(ws)
      if (Math.max(pinged ?? 0, who?.since ?? 0) < limit) stale.push(ws)
      else if (who && who.until < now) old.push(ws)
    }
    this.dropAll(stale, Close.stale, "stale")
    this.dropAll(old, Close.bad_ticket, "too old")
    this.dropLate()
    this.guests.prune()
    this.gate.prune()
  }

  // The runtime does not answer the close of a hibernatable connection, and 1005, 1006 and 1015
  // cannot be sent back.
  override webSocketClose(ws: WebSocket, code: number) {
    const silent = code === 1005 || code === 1006 || code === 1015
    this.drop(ws, silent ? 1000 : code, "")
  }

  override webSocketError(ws: WebSocket) {
    this.drop(ws, 1011, "")
  }
}
