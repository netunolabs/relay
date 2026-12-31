import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http"
import { finished } from "node:stream/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { CUT, type Forwarded, forward } from "./forward.ts"
import { overhear } from "./overhear.ts"

/** Who answers a request from the Worker. `cloudflare` is what the cloud would answer. */
export type Leg = "api" | "agent" | "cloudflare" | "nobody"

/** The calls in the contract between the room and whoever answers it. */
export type CallRoute = "state" | "sync" | "snapshot" | "turn"

/** What someone asked to break in a call. */
export type Breakage =
  /** Answers this, and calls nobody. */
  | { how: "status"; status: number }
  /** Waits before the call. */
  | { how: "slow"; ms: number }
  /** Makes the call, and the connection drops in place of the answer. */
  | { how: "lost" }

export interface Outgoing {
  leg: Leg
  /** Null for what is not in the contract. */
  route: CallRoute | null
  method: string
  /** The URL that the Worker asked for, without the protocol. */
  address: string
  /** What was broken in it, because someone asked. */
  breakage: Breakage | null
}

/** The watcher of a call gets the raw bytes of both bodies, as they go through. */
export interface CallWatcher {
  sent?(bytes: Buffer): void
  /** The answer started. */
  answered?(status: number, headers: OutgoingHttpHeaders): void
  received?(bytes: Buffer): void
  /** It ended. `failure` says why the answer did not come, or did not come whole. */
  ended?(failure: string | null): void
}

export interface OutboundOptions {
  api: URL | null
  agent: URL | null
  /** Who answers for the agent inside this process, in place of a URL. */
  example?: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  /** Hears how each request ended, and how long it took. What someone broke does not count. */
  heard?: (outgoing: Outgoing, forwarded: Forwarded, ms: number) => void
}

const TRACE = "www.cloudflare.com/cdn-cgi/trace"
const ROUTE = /\/(?:(sync|snapshot|turn)|rooms\/[^/]+\/(state))(?:\?|$)/
// The two from Miniflare, and the one that makes an API compress: a watcher reads the answer as it is.
const DROPPED = ["mf-custom-node-service", "cf-worker", "accept-encoding"]
/** What the Worker sees as a network failure, and not as an answer. */
export const LOST = "lost"

/** Whether the request goes under this URL. Miniflare does not say which protocol the Worker used. */
const isUnder = (base: URL | null, address: string): base is URL =>
  base !== null &&
  address.startsWith(`${base.host}${base.pathname.replace(/\/$/, "")}/`)

const hasGone = (res: ServerResponse) => res.closed || res.destroyed

/** Reads the request to the end, with nobody to answer it. */
const drain = (req: IncomingMessage) =>
  finished(req.resume(), { writable: false }).catch(() => {})

/** Waits, or gives up when the caller does. */
async function wait(ms: number, res: ServerResponse): Promise<void> {
  const gone = new AbortController()
  const leave = () => gone.abort()
  res.once("close", leave)
  await sleep(ms, undefined, { signal: gone.signal }).catch(() => {})
  res.off("close", leave)
}

/** Everything that the Worker calls goes through here. Only calls to the API or the agent leave. */
export class Outbound {
  /** Says what to break in a call, if anything. Asked once per call. */
  breaks: (route: CallRoute) => Breakage | null = () => null
  private readonly options: OutboundOptions
  private readonly listeners = new Set<(call: Outgoing) => CallWatcher>()

  constructor(options: OutboundOptions) {
    this.options = options
  }

  /** Who answers a route now: in `embedded` there is no API, and only the agent is called. */
  legFor(route: CallRoute): Leg {
    const { api, agent } = this.options
    if (api) return "api"
    return agent && route === "turn" ? "agent" : "nobody"
  }

  /** Tells about each call before it leaves, and asks for its watcher. Returns how to stop. */
  opened(listener: (call: Outgoing) => CallWatcher): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  readonly handle = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const { host = "", ...headers } = req.headers
    for (const name of DROPPED) delete headers[name]
    req.headers = { ...headers, host }
    const outgoing = this.outgoingOf(`${host}${req.url}`, req.method ?? "GET")
    const watchers = [...this.listeners].map((listener) => listener(outgoing))
    const ended = watchers.length ? overhear(req, res, watchers) : null
    const began = performance.now()
    const forwarded = await this.send(outgoing, req, res)
    if (!outgoing.breakage)
      this.options.heard?.(outgoing, forwarded, performance.now() - began)
    ended?.(forwarded.failure)
    if (forwarded.failure && !res.headersSent) res.writeHead(502).end()
  }

  private outgoingOf(address: string, method: string): Outgoing {
    const leg = this.legOf(address)
    const isOurs = leg === "api" || leg === "agent"
    const [, action, state] = (isOurs && ROUTE.exec(address)) || []
    const route = ((action ?? state) as CallRoute | undefined) ?? null
    const breakage = route && this.breaks(route)
    return { leg, route, method, address, breakage }
  }

  private legOf(address: string): Leg {
    const { api, agent } = this.options
    if (isUnder(api, address)) return "api"
    if (isUnder(agent, address)) return "agent"
    return address === TRACE ? "cloudflare" : "nobody"
  }

  private async send(
    outgoing: Outgoing,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<Forwarded> {
    const { breakage } = outgoing
    if (breakage?.how === "status") {
      await drain(req)
      res.writeHead(breakage.status).end()
      return { status: breakage.status, type: "" }
    }
    if (breakage?.how === "slow") {
      await wait(breakage.ms, res)
      if (hasGone(res)) return { failure: CUT }
    }
    return this.deliver(outgoing, req, res)
  }

  private async deliver(
    { leg, breakage }: Outgoing,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<Forwarded> {
    const { api, agent, example } = this.options
    if (leg === "cloudflare") {
      res.writeHead(200, { "content-type": "text/plain" }).end("colo=LOCAL\n")
      return { status: 200, type: "text/plain" }
    }
    const isLost = breakage?.how === "lost"
    if (leg === "agent" && example) {
      if (isLost) return this.lose(req, res)
      await example(req, res)
      return { status: res.statusCode, type: "" }
    }
    const to = leg === "api" ? api : leg === "agent" ? agent : null
    if (!to) return { failure: "blocked" }
    const forwarded = await forward(req, res, to, { isLost })
    return isLost && !forwarded.failure ? this.lose(req, res) : forwarded
  }

  /** A body still to be read would hold the connection that must drop. */
  private async lose(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<Forwarded> {
    await drain(req)
    res.destroy()
    return { failure: LOST }
  }
}
