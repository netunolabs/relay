import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { text } from "node:stream/consumers"
import { readCall } from "@netunolabs/relay-contract/calls"
import { onTestFinished } from "vitest"
import { healthz } from "./project.ts"

const CALL_MS = 60_000

/** What the fake relay knows. A test changes it midway. */
interface Knows {
  kids: string[]
  secret: string
  /** How far its clock is ahead of the one here, in ms. */
  ahead?: number
  /** Answers in its place. */
  answer?: () => Promise<Response> | Response
}

/** A live relay that only says which keys it accepts. */
export async function fakeRelay(knows: Knows) {
  const respond = async (path: string, request: Request) => {
    if (path === "/healthz") return new Response(healthz("v1").body)
    if (knows.answer) return knows.answer()
    const call = await readCall(knows.secret, request, 1_000)
    if (call.refused || Math.abs(knows.ahead ?? 0) > CALL_MS)
      return Response.json({ code: "unauthenticated" }, { status: 401 })
    if (path !== "/internal/keys")
      return Response.json({ code: "not_found" }, { status: 404 })
    return Response.json({ keys: knows.kids, url: null })
  }
  const server = createServer(async (req, res) => {
    const { method = "GET", url = "" } = req
    const body = await text(req)
    const headers = new Headers(req.headers as Record<string, string>)
    const init = { method, headers, ...(body ? { body } : {}) }
    const answer = await respond(url, new Request(`http://relay${url}`, init))
    const date = new Date(Date.now() + (knows.ahead ?? 0)).toUTCString()
    res.writeHead(answer.status, { date }).end(await answer.text())
  })
  await once(server.listen(0, "127.0.0.1"), "listening")
  onTestFinished(() => {
    server.close()
    server.closeAllConnections()
  })
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, knows }
}
