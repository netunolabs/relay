import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import { RelayError } from "@netunolabs/relay-server"
import { endSocket } from "../../local/loopback.ts"
import { Problem } from "../../problem.ts"
import {
  ACT_HEADER,
  API,
  LIVE,
  PAGE,
  type Refusal,
  type Source,
} from "../protocol.ts"
import { Refused } from "../refused.ts"
import { bodyOf } from "./ask.ts"
import { LiveSocket } from "./live-socket.ts"
import { pageFile } from "./page.ts"
import { routeOf } from "./routes.ts"

/** Only what came from here runs, and nobody can put the screen inside another page. */
const POLICY = [
  "default-src 'none'",
  ...["script-src", "style-src", "img-src", "font-src", "connect-src"].map(
    (what) => `${what} 'self'`,
  ),
  ...["base-uri", "form-action", "frame-ancestors"].map(
    (what) => `${what} 'none'`,
  ),
].join("; ")

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": POLICY,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
}

const NOT_BUILT = "the screen is not built yet: run `just screen`"

/** What to tell the caller. An error that nobody expected also goes to the terminal. */
function refusalOf(e: unknown): [status: number, body: Refusal] {
  if (e instanceof Refused)
    return [e.status, { code: e.code, message: e.message }]
  if (e instanceof Problem)
    return [400, { code: "refused", message: e.message }]
  if (e instanceof RelayError)
    return [
      e.status || 502,
      { code: e.code, message: `the relay did not answer: ${e.message}` },
    ]
  console.error(e)
  const why = e instanceof Error ? e.message : `${e}`
  return [500, { code: "failed", message: `the screen failed: ${why}` }]
}

function answer(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return void res.destroy()
  res.writeHead(status, { ...HEADERS, "content-type": "application/json" })
  res.end(JSON.stringify(body))
}

/** Answers everything under `/_inspect`. The caller already checked where the request comes from. */
export class Desk {
  private readonly source: Source
  private readonly open = new Set<LiveSocket>()

  constructor(source: Source) {
    this.source = source
  }

  async request(req: IncomingMessage, res: ServerResponse, url: URL) {
    const { pathname } = url
    try {
      if (!pathname.startsWith(`${API}/`)) return await this.page(res, pathname)
      answer(res, 200, await this.ask(req, url))
    } catch (e) {
      answer(res, ...refusalOf(e))
    }
  }

  upgrade(req: IncomingMessage, socket: Duplex, { pathname }: URL) {
    const { origin, host } = req.headers
    // CORS does not cover a WebSocket: without this, another page on this computer would read it all.
    const isMine = !origin || URL.parse(origin)?.host === host
    const { source } = this
    if (!isMine) return endSocket(socket, "403 Forbidden")
    if (pathname !== LIVE || !source.live)
      return endSocket(socket, "404 Not Found")
    const live = LiveSocket.accept(req, socket)
    if (!live) return
    this.open.add(live)
    const listen = () => source.live?.((message) => live.tell(message))
    let stop = listen()
    // Listening again brings another `hello`, and with it the screen reads again what it missed.
    live.returned(() => {
      stop?.()
      stop = listen()
    })
    live.closed(() => {
      this.open.delete(live)
      stop?.()
    })
  }

  close() {
    for (const live of this.open) live.close()
  }

  private async ask(req: IncomingMessage, { pathname, searchParams }: URL) {
    // A link or an iframe on another page gets this far, and a read is enough to wake a room.
    const { "sec-fetch-site": from = "none" } = req.headers
    if (from !== "same-origin" && from !== "none")
      throw new Refused(403, "forbidden", "only the screen itself can ask this")
    const { params, method, run } = routeOf(pathname.slice(API.length))
    if (req.method !== method)
      throw new Refused(405, "bad_method", `this route is ${method}`)
    // A form on another site cannot set a header, and a `fetch` would ask for permission first.
    if (method === "POST" && req.headers[ACT_HEADER] === undefined)
      throw new Refused(403, "forbidden", `missing header ${ACT_HEADER}`)
    const body = method === "POST" ? await bodyOf(req) : {}
    const said = run(this.source, { params, query: searchParams, body })
    if (said) return await said
    throw new Refused(404, "not_here", "this cannot be seen from here")
  }

  private async page(res: ServerResponse, pathname: string) {
    const path = pathname.slice(PAGE.length)
    const file = await pageFile(path)
    if (!file)
      throw new Refused(
        ...([404, "not_found"] as const),
        path === "" || path === "/" ? NOT_BUILT : "this file does not exist",
      )
    res.writeHead(200, { ...HEADERS, "content-type": file.type })
    res.end(file.data)
  }
}
