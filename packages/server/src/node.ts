import type { IncomingMessage, ServerResponse } from "node:http"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { ReadableStream as NodeStream } from "node:stream/web"
import { MAX_CALL_BYTES } from "@netunolabs/relay-contract/calls"
import { broken, refuse } from "./refuse.ts"

export type WebHandler = (request: Request) => Response | Promise<Response>

export type NodeHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>

export interface NodeOptions {
  /** The largest body that passes. Default: 12 MB, that of the largest snapshot of a doc. */
  maxBytes?: number
}

const READ_ALREADY =
  "the body of this request was read before `toNode`, and the signature of the relay covers the bytes " +
  "as they arrived. In Express, mount this route before `express.json()`. In Fastify, put it in a " +
  "separate plugin, with `removeAllContentTypeParsers()`."

function readAlready(): Response {
  console.error(READ_ALREADY)
  const said = { code: "misconfigured", message: READ_ALREADY }
  return Response.json(said, { status: 500 })
}

const NOT_A_HOST = /^$|[/?#@\\]/
const REWRITTEN = /[#\\]|\/(\.|%2e){1,2}(\/|$)/i

/**
 * The whole URL, which Express cuts in `url`, or null if `URL` would read another path in it: the
 * route was already picked from what arrived.
 */
function urlOf(req: IncomingMessage & { originalUrl?: string }): URL | null {
  const { host = "localhost" } = req.headers
  const at = req.originalUrl ?? req.url ?? "/"
  const [path = ""] = at.split("?")
  if (NOT_A_HOST.test(host) || !path.startsWith("/") || REWRITTEN.test(path))
    return null
  return URL.parse(`http://${host}${at}`)
}

class TooBig extends Error {}

async function* bytesOf(req: IncomingMessage, max: number) {
  let size = 0
  // Without this, leaving the body midway would close the connection before the answer.
  const parts = req.iterator({ destroyOnReturn: false })
  for await (const part of parts as AsyncIterable<Uint8Array>) {
    size += part.byteLength
    if (size > max) throw new TooBig()
    yield part
  }
}

function requestOf(
  req: IncomingMessage,
  url: URL,
  max: number,
  signal: AbortSignal,
): Request {
  const headers = Object.entries(req.headers).map(
    ([k, v]): [string, string] => [k, String(v)],
  )
  const { method = "GET" } = req
  const init = { method, headers, signal }
  if (method === "GET" || method === "HEAD") return new Request(url, init)
  // Only whoever reads the body pulls it: `Readable.toWeb` would pull one piece and hold the rest.
  const body = NodeStream.from(bytesOf(req, max))
  return new Request(url, { ...init, body, duplex: "half" } as RequestInit)
}

/** One that Node could not send would crash the process, or leave the caller waiting. */
function assertFresh(response: Response | undefined) {
  if (!response?.status || response.bodyUsed || response.body?.locked)
    throw new Error("the handler did not return a new `Response`")
}

function putHeaders(headers: Headers, res: ServerResponse) {
  for (const [name, value] of headers)
    if (name === "set-cookie") res.appendHeader(name, value)
    else res.setHeader(name, value)
}

async function send(response: Response, res: ServerResponse): Promise<void> {
  const { status, headers, body } = response
  let stream: Readable | null = null
  try {
    stream = body && Readable.fromWeb(body as NodeStream)
    putHeaders(headers, res)
  } catch (e) {
    stream?.destroy()
    for (const name of headers.keys()) res.removeHeader(name)
    return send(broken(e), res)
  }
  res.statusCode = status
  if (!stream) return void res.end()
  try {
    // An error midway drops the connection: a clean end would pass for a whole answer.
    await pipeline(stream, res)
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException
    if (code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(e)
  }
}

/**
 * Connects a handler to `node:http`, Express and Fastify. Mount it before `express.json()`: the
 * signature covers the body as it arrived. After it, you get a 500.
 */
export function toNode(
  handler: WebHandler,
  { maxBytes = MAX_CALL_BYTES.api }: NodeOptions = {},
): NodeHandler {
  const answer = async (req: IncomingMessage, signal: AbortSignal) => {
    const url = urlOf(req)
    if (!url) return refuse("bad_request")
    if (req.method !== "GET" && req.readableDidRead) return readAlready()
    try {
      const response = await handler(requestOf(req, url, maxBytes, signal))
      assertFresh(response)
      return response
    } catch (e) {
      if (e instanceof TooBig) return refuse("too_big")
      // The caller is already gone: the error only says so.
      return signal.aborted ? new Response(null) : broken(e)
    }
  }
  return async (req, res) => {
    const cut = new AbortController()
    res.once("close", () => {
      if (!res.writableFinished) cut.abort()
    })
    // The rest of what nobody read would sit in front of the next request on this connection.
    res.once("finish", () => req.resume())
    const response = await answer(req, cut.signal)
    // Whoever answered earlier, like a time limit in the app, may still be sending.
    if (!res.destroyed && !res.headersSent) return send(response, res)
    await response.body?.cancel().catch(() => {})
  }
}
