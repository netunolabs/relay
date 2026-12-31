import { type IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import { isLoopback } from "@netunolabs/relay-contract"

const REFUSAL = JSON.stringify({
  ...{ code: "forbidden", message: "only for this computer" },
})

export const isHere = (address: string): boolean =>
  isLoopback(URL.parse(address))

/**
 * Whether the caller is on this computer. Only `Host` stops a site whose DNS now points here:
 * for the browser, its origin is still the same.
 */
export function isFromHere({ headers }: IncomingMessage): boolean {
  const { host, origin } = headers
  if (!host || !isHere(`http://${host}`)) return false
  if (origin !== undefined) return isHere(origin)
  // An image or a script comes without `Origin`, even from another site. A link may come in.
  const isOutside = headers["sec-fetch-site"] === "cross-site"
  return !isOutside || headers["sec-fetch-mode"] === "navigate"
}

/** Answers a connection that wanted to change protocol, and closes it. */
export function endSocket(socket: Duplex, status: string, body = "") {
  const head = `content-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}`
  socket.end(
    `HTTP/1.1 ${status}\r\nconnection: close\r\n${head}\r\n\r\n${body}`,
  )
}

/** Guards everything that belongs to the CLI. Refuses a caller from outside, and says if it did. */
export function isTurnedAway(
  req: IncomingMessage,
  to: ServerResponse | Duplex,
): boolean {
  if (isFromHere(req)) return false
  if (!(to instanceof ServerResponse)) endSocket(to, "403 Forbidden", REFUSAL)
  else to.writeHead(403, { "content-type": "application/json" }).end(REFUSAL)
  return true
}
