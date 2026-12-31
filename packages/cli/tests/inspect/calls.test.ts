import { type IncomingMessage, request, type ServerResponse } from "node:http"
import { gzipSync } from "node:zlib"
import { describe, expect, test } from "vitest"
import { Calls } from "../../src/inspect/calls.ts"
import { MAX_BODY_BYTES, MAX_CALLS } from "../../src/inspect/protocol.ts"
import { type Breakage, Outbound } from "../../src/local/outbound.ts"
import { until } from "../tab.ts"
import { ask, serve } from "../web.ts"

type Answer = (req: IncomingMessage, res: ServerResponse) => void

/** The outbound side of the Worker, its log and an API that answers like this. */
async function calls(answer: Answer, breakage: Breakage | null = null) {
  const app = await serve(answer)
  const outbound = new Outbound({
    ...{ api: new URL("/relay", app.url), agent: null },
  })
  outbound.breaks = () => breakage
  const recorded = new Calls(outbound)
  const { url } = await serve(outbound.handle)
  const call = (path: string, body = "", host = app.url.host) =>
    ask(new URL(path, url), {
      ...{ method: "POST", body, headers: { host, "cf-worker": "realtime" } },
    }).catch(() => null)
  const ended = (n: number) =>
    until(() => recorded.find(n)?.totalMs != null, `call ${n} ends`)
  return { calls: recorded, call, ended }
}

const example = async () => {
  throw new Error("the example agent should not be called")
}

describe("the log of the calls", () => {
  test("has the route, the room, the status, the times and both bodies", async () => {
    const {
      calls: all,
      call,
      ended,
    } = await calls((req, res) => {
      res.writeHead(200, { "content-type": "application/json" })
      req.resume().once("end", () => res.end('{"acked":3}'))
    })
    const body = JSON.stringify({ v: 1, room: "room", block: "doc", lines: [] })
    await call("/relay/sync", body)
    await ended(1)
    expect(all.find(1)).toMatchObject({
      ...{ n: 1, leg: "api", route: "sync", method: "POST", room: "room" },
      ...{ status: 200, failure: null, provoked: null },
      ...{ sentBytes: body.length, receivedBytes: 11 },
      sent: { content: { is: "json", value: JSON.parse(body) } },
      received: { content: { is: "json", value: { acked: 3 } } },
    })
    expect(all.find(1)?.ms).toBeGreaterThan(0)
  })

  test("shows a compressed answer as bytes, not as garbage", async () => {
    const {
      calls: all,
      call,
      ended,
    } = await calls((_, res) => {
      res.writeHead(200, { "content-encoding": "gzip" })
      res.end(gzipSync('{"acked":3}'))
    })
    await call("/relay/sync")
    await ended(1)
    expect(all.find(1)?.received.content).toEqual({
      ...{ is: "bytes", hex: expect.stringMatching(/^1f8b/) },
    })
  })

  test("also takes the room from the path", async () => {
    const { calls: all, call, ended } = await calls((_, res) => res.end("{}"))
    await call("/relay/rooms/room%3Aone/state")
    await ended(1)
    expect(all.rows({}).rows[0]).toMatchObject({
      ...{ route: "state", room: "room:one" },
    })
  })

  test("says why a call failed, and what was provoked", async () => {
    const lost = await calls((_, res) => res.end("{}"), { how: "lost" })
    await lost.call("/relay/sync")
    await lost.ended(1)
    expect(lost.calls.find(1)?.provoked).toContain("was lost")
    const down = await calls((_, res) => void res.destroy())
    await down.call("/relay/sync")
    await down.ended(1)
    expect(down.calls.find(1)).toMatchObject({
      ...{ failure: expect.any(String), provoked: null },
    })
  })

  test.each<Breakage>([{ how: "lost" }, { how: "status", status: 503 }])(
    "names the room of a call that nobody answered: $how",
    async (breakage) => {
      const agent = new URL("http://agent.invalid/relay")
      const outbound = new Outbound({ api: null, agent, example })
      outbound.breaks = () => breakage
      const recorded = new Calls(outbound)
      const { url } = await serve(outbound.handle)
      const body = JSON.stringify({ room: "room", messages: [] })
      // The body comes after the headers, like the ones the Worker sends.
      const headers = { host: agent.host, "content-length": body.length }
      const post = request(new URL("/relay/turn", url), {
        ...{ method: "POST", headers },
      })
      post.on("error", () => {}).flushHeaders()
      await until(() => recorded.find(1), "it starts")
      post.end(body)
      await until(() => recorded.find(1)?.totalMs != null, "it ends")
      expect(recorded.rows({ room: "room" }).rows).toMatchObject([
        { route: "turn", leg: "agent", sentBytes: body.length },
      ])
    },
  )

  test("shows an answer that comes bit by bit before it ends", async () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    const {
      calls: all,
      call,
      ended,
    } = await calls(async (_, res) => {
      res.write("one")
      await promise
      res.end("two")
    })
    const asked = call("/relay/sync")
    await until(() => all.rows({}).rows[0]?.status, "the status")
    expect(all.changed()).toMatchObject([{ n: 1, status: 200, totalMs: null }])
    expect(all.changed()).toEqual([])
    resolve()
    await asked
    await ended(1)
    expect(all.changed()).toMatchObject([{ n: 1, receivedBytes: 6 }])
  })

  test("keeps only the start of a big body, and counts its whole size", async () => {
    const big = "x".repeat(MAX_BODY_BYTES * 2)
    const {
      calls: all,
      call,
      ended,
    } = await calls((req, res) => {
      req.resume().once("end", () => res.end(big))
    })
    const said = await call("/relay/sync", big)
    await ended(1)
    expect(said?.body).toHaveLength(big.length)
    const { sent, received } = all.find(1) ?? {}
    for (const body of [sent, received])
      expect(body).toMatchObject({ bytes: big.length, isWhole: false })
    expect(JSON.stringify(all.find(1)).length).toBeLessThan(big.length * 1.1)
  })

  test("keeps the last 1,000", async () => {
    const { calls: all, call, ended } = await calls((_, res) => res.end("{}"))
    for (let i = 0; i < MAX_CALLS + 1; i += 50)
      await Promise.all(Array.from({ length: 50 }, () => call("/relay/sync")))
    await ended(MAX_CALLS + 50)
    expect(all.find(50)).toBeNull()
    expect(all.rows({ max: 5_000 }).rows).toHaveLength(MAX_CALLS)
  })

  test("leaves out what the screen itself makes the room ask", async () => {
    const { calls: all, call } = await calls((_, res) => res.end("{}"))
    await call("/cdn-cgi/trace", "", "www.cloudflare.com")
    expect(all.rows({}).rows).toEqual([])
  })
})
