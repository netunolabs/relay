import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import https from "node:https"
import type { Duplex } from "node:stream"
import { pipeline } from "node:stream/promises"
import { urlToHttpOptions } from "node:url"
import type { Lines } from "./lines.ts"

/** The caller gave up before the answer started. */
export const CUT = "cut"

/** How a forwarded request ended: the answer that came, or why none did. */
export type Forwarded =
  | { status: number; type: string; failure?: undefined }
  | { failure: string }

// They apply to a single connection, and each side has its own.
const HOP = new Set(["connection", "keep-alive", "proxy-connection"])

const passing = (headers: IncomingHttpHeaders): IncomingHttpHeaders =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP.has(name)))

/**
 * Forwards a request as it arrived, and the answer as it comes. If nothing answers, or with
 * `isLost`, the caller takes care of `res`.
 */
export function forward(
  req: IncomingMessage,
  res: ServerResponse,
  to: URL,
  { isLost = false } = {},
): Promise<Forwarded> {
  const { request } = to.protocol === "https:" ? https : http
  const { promise, resolve } = Promise.withResolvers<Forwarded>()
  const up = request({
    ...urlToHttpOptions(to),
    ...{ path: req.url, method: req.method, headers: passing(req.headers) },
    // A kept connection may have dropped on the other side already, and a POST is not retried on its own.
    agent: false,
  })
  up.on("error", (e: NodeJS.ErrnoException) =>
    resolve({ failure: e.code ?? e.message }),
  )
  up.on("response", (from) => {
    const { statusCode: status = 502, headers } = from
    resolve({ status, type: headers["content-type"] ?? "" })
    if (isLost) return void from.resume()
    res.writeHead(status, passing(headers))
    // The first piece of a streamed answer can take long, and the status already says it was heard.
    res.flushHeaders()
    pipeline(from, res).catch(() => {})
  })
  res.once("close", () => {
    resolve({ failure: CUT })
    up.destroy()
  })
  req.pipe(up)
  return promise
}

/** Takes a connection that changes protocol to another URL. */
export function tunnel(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  to: URL,
  lines: Lines,
): void {
  lines.connect(req, socket, head, to)
}
