import {
  type CloseCode,
  closeOf,
  type Level,
  MARK,
  PING,
  PONG,
  SUBPROTOCOL,
} from "@netunolabs/relay-contract"

export type { CloseCode, Level }

export type Status = "connecting" | "connected" | "disconnected" | "denied"

/** What your API answers to a ticket request. */
export interface Ticket {
  ticket: string
  url: string
  room: string
  level: Level
}

export interface SocketOptions {
  /** The signal aborts a request nobody waits for any more. */
  ticket: (signal: AbortSignal) => Promise<Ticket>
  /** The requested room: a ticket for another one opens nothing. */
  room?: string
  onMessage: (data: ArrayBuffer | string) => void
  /** What to open along with the connection, to save a round trip. */
  query?: () => [string, string][]
  /**
   * The code says why the relay closed. `null`: it was the network, or your API denied the ticket.
   */
  onStatus?: (status: Status, reason: string, code: CloseCode | null) => void
  /** Comes before each connection: the person may now be read-only. */
  onLevel?: (level: Level) => void
  /** Outside the browser, which sends `origin` by itself. */
  headers?: Record<string, string>
  pingMs?: number
}

export class TicketError extends Error {
  readonly code: string
  readonly retryAfterMs: number

  constructor(code: string, retryAfterMs = 0) {
    super(code)
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}

// Only these stop for good. Any other failure passes by itself, and stopping would lock out people
// who still have access.
const FINAL = new Set(["not_found", "unauthenticated", "conflict"])
// The same app, sending the same thing, would be refused again: in a loop, that wastes tickets.
const STOPS = new Set<CloseCode | null>([
  "bad_message",
  "forbidden",
  "too_big",
  "outdated",
])
const MAX_BAD_TICKETS = 3
const REST_MS = 300_000
const LIMIT_WAIT_MS = 5_000
const KICK_SPREAD_MS = 2_000
const MAX_WAIT_MS = 300_000
const PONG_WAIT_MS = 10_000
// More than the 15 s the room waits for the API when it opens.
const DIAL_MS = 30_000
const STEADY_MS = 10_000
const LOST = 4000

/** Whatever still comes from this connection reaches nobody. */
function deafen(ws: WebSocket) {
  ws.onclose = ws.onmessage = ws.onopen = ws.onerror = null
}

const page = globalThis as unknown as Partial<EventTarget>
const tab = () => (globalThis as { document?: Document }).document

/** A connection to a room, which comes back by itself and asks for a new ticket each time. */
export class RelaySocket {
  status: Status = "disconnected"
  private readonly opts: SocketOptions
  private ws: WebSocket | null = null
  private closed = true
  private attempts = 0
  private dialing = 0
  private asking: AbortController | null = null
  private openedAt = 0
  /** How many tickets in a row the room refused. */
  private turnedAway = 0
  /**
   * The room refused: the network coming back does not try again, but the person coming back to the
   * tab does.
   */
  private rests = false
  /** What comes next without anyone asking: the next try, or the deadline of this one. */
  private next: ReturnType<typeof setTimeout> | undefined
  private pinger: ReturnType<typeof setInterval> | undefined
  private pongDue: ReturnType<typeof setTimeout> | undefined

  constructor(opts: SocketOptions) {
    this.opts = opts
    page.addEventListener?.("online", this.wake)
    page.addEventListener?.("offline", this.lost)
    tab()?.addEventListener("visibilitychange", this.seen)
    if (tab()) page.addEventListener?.("pageshow", this.seen)
  }

  private set(status: Status, reason = "", code: CloseCode | null = null) {
    if (this.status === status) return
    this.status = status
    this.opts.onStatus?.(status, reason, code)
  }

  connect() {
    if (!this.closed) return
    this.closed = false
    void this.dial()
  }

  disconnect() {
    this.closed = true
    this.rests = false
    clearTimeout(this.next)
    this.asking?.abort()
    this.end(1000)
    this.set("disconnected")
  }

  destroy() {
    this.disconnect()
    page.removeEventListener?.("online", this.wake)
    page.removeEventListener?.("offline", this.lost)
    tab()?.removeEventListener("visibilitychange", this.seen)
    page.removeEventListener?.("pageshow", this.seen)
  }

  /** Says whether it was sent. What was not is for the caller to keep. */
  send(data: string | Uint8Array<ArrayBuffer>): boolean {
    return this.status === "connected" && this.write(data)
  }

  private write(data: string | Uint8Array<ArrayBuffer>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(data)
    return true
  }

  // The room refused this one: the network coming back does not change its answer.
  private wake = () => {
    if (this.closed || this.ws || this.rests) return
    this.attempts = 0
    void this.dial()
  }

  private lost = () => this.end(LOST)

  // An idle tab does not see the connection die: waiting for the next ping would show an old
  // screen.
  private seen = () => {
    if (tab()?.visibilityState !== "visible") return
    if (this.rests) {
      this.closed = true
      this.connect()
    } else this.ping()
  }

  // The browser's close waits for the other side to answer: on a dead network, it never does.
  private end(code: number) {
    const ws = this.ws
    if (!ws) return
    deafen(ws)
    try {
      ws.close(code)
    } catch {}
    this.gone(code, "local")
  }

  // Two ticket requests can run at once: the answer to the older one does not count.
  private async dial() {
    if (this.ws) return
    this.rests = false
    const mine = ++this.dialing
    const late = () => mine !== this.dialing || this.closed || this.ws !== null
    clearTimeout(this.next)
    this.next = setTimeout(() => this.giveUp(), DIAL_MS)
    this.set("connecting")
    this.asking?.abort()
    const asking = new AbortController()
    this.asking = asking
    try {
      const grant = await this.opts.ticket(asking.signal)
      if (late()) return
      const { room = grant.room } = this.opts
      if (grant.room !== room) throw new TicketError("wrong_room")
      this.open(grant)
    } catch (e) {
      if (late()) return
      const known = e instanceof TicketError ? e : null
      if (known && FINAL.has(known.code)) this.stop(known.code)
      else this.later(known?.retryAfterMs)
    }
  }

  // On a network that dropped silently, neither the request nor the connection answers, and neither
  // fails.
  private giveUp() {
    this.dialing++
    this.asking?.abort()
    if (this.ws) this.end(LOST)
    else this.later()
  }

  private open({ ticket, url, room, level }: Ticket) {
    this.opts.onLevel?.(level)
    // The caller may give up once it learns the level: a connection opened now would never be
    // closed.
    if (this.closed) return
    const query = new URLSearchParams(this.opts.query?.() ?? [])
    const target = `${url}/rooms/${encodeURIComponent(room)}?${query}`
    const protocols = [SUBPROTOCOL, ticket]
    const { headers } = this.opts
    const ws = headers
      ? new WebSocket(target, { protocols, headers } as unknown as string[])
      : new WebSocket(target, protocols)
    ws.binaryType = "arraybuffer"
    this.ws = ws
    ws.onopen = () => {
      this.openedAt = Date.now()
      this.pinger = setInterval(() => this.ping(), this.opts.pingMs ?? 25_000)
      ws.send(PING)
    }
    ws.onmessage = ({ data }) => {
      // On a slow network, the pong waits behind what the room already sent: any frame counts.
      this.answered()
      if (data === PONG) return
      // Proof that this connection reads what the room sends: without it, the room closes it.
      if (typeof data === "string" && data.startsWith(MARK))
        return ws.send(data)
      if (this.status !== "connected") this.enter()
      // The listener may have given up once it learned that it entered.
      if (this.ws === ws) this.opts.onMessage(data)
    }
    ws.onclose = (e) => this.gone(e.code, e.reason)
    // Node 22 reports a failed connection only through `error`. After it opens, `close` always
    // comes.
    ws.onerror = () => {
      if (this.openedAt) return
      deafen(ws)
      this.gone(1006, "")
    }
  }

  // A refusal also opens the connection, then closes it: only whoever entered gets a frame.
  private enter() {
    clearTimeout(this.next)
    this.turnedAway = 0
    this.set("connected")
  }

  private ping() {
    if (!this.write(PING)) return
    // The deadline is that of the first unanswered ping: if every ping restarted it, it would never
    // pass.
    this.pongDue ??= setTimeout(() => this.end(LOST), PONG_WAIT_MS)
  }

  private answered() {
    clearTimeout(this.pongDue)
    this.pongDue = undefined
  }

  private gone(code: number, reason: string) {
    this.ws = null
    clearInterval(this.pinger)
    this.answered()
    if (this.openedAt && Date.now() - this.openedAt > STEADY_MS)
      this.attempts = 0
    this.openedAt = 0
    if (this.closed) return
    const why = closeOf(code)
    if (STOPS.has(why)) return this.stop(reason, why)
    if (why === "bad_ticket" && ++this.turnedAway >= MAX_BAD_TICKETS) {
      this.rests = true
      return this.later(REST_MS, reason, why)
    }
    // When many are kicked at once, all come back at once: without spreading them out, your API
    // gets every request at the same instant.
    const spread = why === "kicked" ? Math.random() * KICK_SPREAD_MS : 0
    this.later(why === "limited" ? LIMIT_WAIT_MS : spread, reason, why)
  }

  private stop(reason: string, code: CloseCode | null = null) {
    this.closed = true
    // By the time the person comes back to the tab, a new app may be live: one try is worth it.
    this.rests = code === "outdated"
    clearTimeout(this.next)
    this.set("denied", reason, code)
  }

  private later(atLeast = 0, reason = "", code: CloseCode | null = null) {
    const growing = Math.min(10_000, 400 * 2 ** this.attempts++)
    const wait = atLeast + Math.random() * growing
    clearTimeout(this.next)
    this.next = setTimeout(() => void this.dial(), wait)
    // Last: a listener may destroy the connection, and the retry already scheduled goes with it.
    this.set("disconnected", reason, code)
  }
}

// A proxy may send a date instead of the seconds. Without a number there would be no wait, and the
// request would loop.
function waitOf(retryAfter: string): number {
  const seconds = Number(retryAfter)
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(retryAfter) - Date.now()
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_WAIT_MS) : 0
}

export async function ticketError(res: Response): Promise<TicketError> {
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null
  const code = body?.code
  return new TicketError(
    typeof code === "string" ? code : `http_${res.status}`,
    waitOf(res.headers.get("retry-after") ?? "0"),
  )
}
