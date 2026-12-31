import type { IncomingMessage, ServerResponse } from "node:http"
import { isObject } from "@netunolabs/relay-contract"
import { type Relay, RelayError } from "@netunolabs/relay-server"
import { isFromHere } from "./loopback.ts"
import { devTicketOf } from "./ticket.ts"

const MAX_BYTES = 10_000

type Answer = [status: number, body: object | null]

/** The body as an object. Null if it is not one, or if it is too long. */
async function bodyOf(
  req: IncomingMessage,
): Promise<Record<string, unknown> | null> {
  const parts: Buffer[] = []
  let size = 0
  // Closed midway, the request would take the answer down with it.
  const pieces = req.iterator({ destroyOnReturn: false })
  for await (const part of pieces as AsyncIterable<Buffer>) {
    size += part.byteLength
    if (size > MAX_BYTES) return null
    parts.push(part)
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(parts).toString())
    return isObject(body) ? body : null
  } catch {
    return null
  }
}

async function ticket(relay: Relay, req: IncomingMessage): Promise<Answer> {
  if (req.method === "OPTIONS") return [204, null]
  if (req.method !== "POST") return [405, { code: "bad_method" }]
  const body = await bodyOf(req)
  if (!body) return [400, { code: "malformed" }]
  try {
    return [200, await devTicketOf(relay, body)]
  } catch (e) {
    if (!(e instanceof RelayError)) throw e
    return [e.status, { code: e.code, message: e.message }]
  }
}

/** Gives a ticket to a caller on this computer, with the name and the level it asks for. */
export async function answerTicket(
  relay: Relay,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { origin } = req.headers
  const isHere = isFromHere(req)
  const [status, body]: Answer = isHere
    ? await ticket(relay, req)
    : [403, { code: "forbidden", message: "only for this computer" }]
  const cors =
    isHere && origin
      ? {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "POST",
          "access-control-allow-headers": "content-type",
        }
      : {}
  res.writeHead(status, {
    ...{ "content-type": "application/json", "cache-control": "no-store" },
    ...{ vary: "origin", ...cors },
  })
  res.end(body ? JSON.stringify(body) : undefined)
}
