import type { IncomingHttpHeaders, IncomingMessage } from "node:http"
import { connect } from "node:net"
import type { Duplex } from "node:stream"
import { fromBase64Url, isObject, isRoom } from "@netunolabs/relay-contract"
import { type Delay, Way } from "./way.ts"

export type { Delay } from "./way.ts"

/**
 * A watcher gets the raw bytes as they reach the other side. Each direction starts with the
 * HTTP header of the handshake, up to the empty line.
 */
export interface Watcher {
  /** From the tab to the room. */
  sent?(bytes: Buffer): void
  /** From the room to the tab. */
  received?(bytes: Buffer): void
  closed?(): void
}

const ROOM = /^\/rooms\/([^/?]+)\/?(?:\?|$)/

function roomOf(path: string): string | null {
  try {
    const room = decodeURIComponent(ROOM.exec(path)?.[1] ?? "")
    return isRoom(room) ? room : null
  } catch {
    return null
  }
}

/** What the ticket says. The signature is not checked, and is left out. */
function claimsOf(headers: IncomingHttpHeaders): Record<string, unknown> {
  const [, ticket = ""] = `${headers["sec-websocket-protocol"]}`.split(",")
  try {
    const [, body = ""] = ticket.trim().split(".")
    const claims: unknown = JSON.parse(
      new TextDecoder().decode(fromBase64Url(body)),
    )
    return isObject(claims) ? claims : {}
  } catch {
    return {}
  }
}

function headOf({ method, url, rawHeaders }: IncomingMessage): Buffer {
  const lines = [`${method} ${url} HTTP/1.1`]
  for (let i = 0; i < rawHeaders.length; i += 2)
    lines.push(`${rawHeaders[i]}: ${rawHeaders[i + 1]}`)
  return Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "latin1")
}

/** A WebSocket connection that goes through the door, and its network faults. */
export class Line {
  readonly id: string
  /** When it opened, in ms. */
  readonly at = Date.now()
  /** The path of the request, with the query. */
  readonly path: string
  readonly headers: IncomingHttpHeaders
  /** The room in the path, if there is one. */
  readonly room: string | null
  readonly claims: Record<string, unknown>
  private readonly tab: Duplex
  private readonly relay: Duplex
  private readonly there: Way
  private readonly back: Way
  private readonly watchers = new Set<Watcher>()
  private isOpen = true

  constructor(id: string, req: IncomingMessage, tab: Duplex, relay: Duplex) {
    this.id = id
    this.path = req.url ?? "/"
    this.headers = req.headers
    this.room = roomOf(this.path)
    this.claims = claimsOf(req.headers)
    this.tab = tab
    this.relay = relay
    this.there = new Way(tab, relay, (bytes) => {
      for (const watcher of this.watchers) watcher.sent?.(bytes)
    })
    // Before the relay answers, the tab has nothing to send: all it can do is give up.
    this.there.isAlert = true
    this.back = new Way(relay, tab, (bytes) => {
      this.there.isAlert = false
      for (const watcher of this.watchers) watcher.received?.(bytes)
    })
  }

  /** Who entered through it, like `user:ana`. */
  get person(): string | null {
    const { sub } = this.claims
    return typeof sub === "string" ? sub : null
  }

  get isFrozen(): boolean {
    return this.back.isFrozen
  }

  get delay(): Delay | null {
    return this.back.delay
  }

  /** Copies what goes through from here on. Returns how to stop. */
  watch(watcher: Watcher): () => void {
    this.watchers.add(watcher)
    return () => void this.watchers.delete(watcher)
  }

  /** Drops the TCP connection on both sides, without a close frame. */
  cut() {
    this.tab.destroy()
    this.relay.destroy()
  }

  /** Stops carrying, in both directions. Nobody is told, and what arrives waits. */
  freeze(isFrozen: boolean) {
    this.there.freeze(isFrozen)
    this.back.freeze(isFrozen)
  }

  /** Delays both directions. With `null`, what was on its way arrives now. */
  slow(delay: Delay | null) {
    this.there.slow(delay)
    this.back.slow(delay)
  }

  /** Starts carrying, with what Node has already read of the request. Only `Lines` calls it. */
  start(req: IncomingMessage, head: Buffer, over: () => void) {
    for (const end of [this.tab, this.relay]) {
      end.once("error", () => this.cut())
      end.once("close", () => {
        if (!this.tab.destroyed || !this.relay.destroyed || !this.isOpen) return
        this.isOpen = false
        over()
        for (const watcher of this.watchers) watcher.closed?.()
      })
    }
    this.tab.once("end", () => {
      if (this.isFrozen && this.there.isAlert) this.cut()
    })
    this.there.take(headOf(req))
    if (head.length) this.there.take(head)
  }
}

/** The connections open through the door. */
export class Lines {
  private readonly open = new Map<string, Line>()
  private readonly listeners = new Set<(line: Line) => void>()
  private count = 0

  /** Oldest first. */
  get all(): Line[] {
    return [...this.open.values()]
  }

  find(id: string): Line | undefined {
    return this.open.get(id)
  }

  /** Tells about each new connection before its first byte. Returns how to stop. */
  opened(listener: (line: Line) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Takes a connection that changes protocol to another URL. */
  connect(req: IncomingMessage, tab: Duplex, head: Buffer, to: URL): Line {
    const relay = connect(Number(to.port), to.hostname)
    const line = new Line(`c${++this.count}`, req, tab, relay)
    this.open.set(line.id, line)
    for (const listener of this.listeners) listener(line)
    line.start(req, head, () => this.open.delete(line.id))
    return line
  }
}
