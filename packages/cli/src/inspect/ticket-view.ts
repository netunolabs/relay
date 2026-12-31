import type { IncomingHttpHeaders } from "node:http"
import { fromBase64Url, isObject } from "@netunolabs/relay-contract"
import type { TicketView } from "./protocol.ts"

function partOf(text: string): Record<string, unknown> | null {
  try {
    const part: unknown = JSON.parse(
      new TextDecoder().decode(fromBase64Url(text)),
    )
    return isObject(part) ? part : null
  } catch {
    return null
  }
}

/** The ticket of a handshake, without the signature: with it, a reader of the screen could enter. */
export function ticketIn(headers: IncomingHttpHeaders): TicketView | null {
  const [, ticket = ""] = `${headers["sec-websocket-protocol"] ?? ""}`.split(
    ",",
  )
  const [head = "", body = ""] = ticket.trim().split(".")
  const [header, claims] = [partOf(head), partOf(body)]
  return header && claims ? { header, claims } : null
}
