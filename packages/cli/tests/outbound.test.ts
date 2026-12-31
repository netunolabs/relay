import type { Message, TurnRequest } from "@netunolabs/relay-server"
import { describe, expect, onTestFinished, test, vi } from "vitest"
import { exampleAgent, replyTo } from "../src/local/example-agent.ts"
import type { Forwarded } from "../src/local/forward.ts"
import { keysIn } from "../src/local/keys.ts"
import {
  type Breakage,
  Outbound,
  type OutboundOptions,
} from "../src/local/outbound.ts"
import { Reach } from "../src/local/reach.ts"
import { until } from "./tab.ts"
import { temporary } from "./temporary.ts"
import { ask, serve } from "./web.ts"

/** The outbound side, called as Miniflare would: the destination comes in `Host`. */
async function outbound(options: Partial<OutboundOptions> = {}) {
  const news: (string | null)[] = []
  const reach = new Reach()
  const out = new Outbound({
    ...{ api: null, agent: null, ...options },
    heard: (...call) => void news.push(reach.news(...call)),
  })
  const { url } = await serve(out.handle)
  const call = (to: string, body = "", signal?: AbortSignal) => {
    const { host, pathname, search } = new URL(to)
    // `workerd` asks for compression in every call.
    const headers = { host, "cf-worker": "realtime", "accept-encoding": "gzip" }
    return ask(new URL(pathname + search, url), {
      ...{ method: "POST", headers, body, ...(signal ? { signal } : {}) },
    })
  }
  return { call, news, out }
}

describe("what the Worker calls", () => {
  test("the API and the agent each get their own calls, at their own path", async () => {
    const seen: string[] = []
    const app = await serve((req, res) => {
      const { "cf-worker": worker, "accept-encoding": coding } = req.headers
      seen.push(`${req.url} ${worker} ${coding}`)
      req.pipe(res)
    })
    const { call } = await outbound({
      api: new URL("/internal/relay", app.url),
      agent: new URL("/agent", app.url),
    })
    const said = await call(`${app.url}internal/relay/sync?a=1`, "body")
    expect(said).toMatchObject({ status: 200, body: "body" })
    await call(`${app.url}agent/turn`)
    expect(seen).toEqual([
      "/internal/relay/sync?a=1 undefined undefined",
      "/agent/turn undefined undefined",
    ])
  })

  test("anything else does not leave this computer", async () => {
    let calls = 0
    const app = await serve((_, res) => {
      calls++
      res.end()
    })
    const { call, news } = await outbound({
      api: new URL("/internal/relay", app.url),
    })
    for (const path of ["other", "internal/relay-2/sync", "internal/relay"])
      expect((await call(`${app.url}${path}`)).status).toBe(502)
    expect((await call("http://example.com/internal/relay/sync")).status).toBe(
      502,
    )
    expect(calls).toBe(0)
    expect(news).toHaveLength(4)
    expect(news[3]).toContain("example.com")
  })

  test("asked where the Worker runs, this computer answers in place of Cloudflare", async () => {
    const { call, news } = await outbound()
    const { body } = await call("https://www.cloudflare.com/cdn-cgi/trace")
    expect(body).toMatch(/^colo=[A-Z]+$/m)
    expect((await call("https://www.cloudflare.com/other")).status).toBe(502)
    expect(news[0]).toBeNull()
  })

  test("an API that is down becomes a 502, reported once until it is back", async () => {
    let status = 200
    const app = await serve((_, res) => void res.writeHead(status).end())
    const api = new URL("/relay", app.url)
    const { call, news } = await outbound({ api })
    await call(`${api}/sync`)
    status = 500
    await call(`${api}/sync`)
    await call(`${api}/sync`)
    status = 200
    await call(`${api}/sync`)
    app.server.close()
    app.server.closeAllConnections()
    expect((await call(`${api}/sync`)).status).toBe(502)
    expect(news).toEqual([
      null,
      expect.stringContaining("the API answered 500"),
      null,
      "the API answers again",
      expect.stringContaining("ECONNREFUSED"),
    ])
  })

  test("an app that has not started yet is one notice, whatever the room", async () => {
    const { url, server } = await serve((_, res) => void res.end())
    server.close()
    const api = new URL("/relay", url)
    const { call, news } = await outbound({ api })
    for (const path of ["rooms/a/state?block=doc", "rooms/b/state", "sync"])
      await call(`${api}/${path}`)
    expect(news).toEqual([expect.stringContaining("ECONNREFUSED"), null, null])
  })

  test("a broken API is back only when every broken route answers", async () => {
    let isFixed = false
    const app = await serve((req, res) => {
      const isBad = /sync|conversation/.test(req.url ?? "") && !isFixed
      res.writeHead(isBad ? 500 : 200).end()
    })
    const api = new URL("/relay", app.url)
    const { call, news } = await outbound({ api })
    const [doc, conversation] = ["doc", "conversation:chat"].map(
      (block) => `rooms/room/state?block=${block}`,
    )
    for (const path of ["sync", conversation, doc, "sync", conversation, doc])
      await call(`${api}/${path}`)
    isFixed = true
    for (const path of ["sync", doc, conversation]) await call(`${api}/${path}`)
    expect(news).toEqual([
      ...["sync", "rooms/…/state"].map((path) =>
        expect.stringMatching(`the API answered 500 at .+/${path}$`),
      ),
      ...[null, null, null, null],
      ...[null, null, "the API answers again"],
    ])
  })

  test("an outage forgets what failed before it: being back is always reported", () => {
    const reach = new Reach()
    const ask = (route: string, forwarded: Forwarded) =>
      reach.news({ leg: "api", address: `api.test/${route}` }, forwarded, 5)
    const ok = { status: 200, type: "application/json" }
    const down = { failure: "ECONNREFUSED" }
    const said = [
      ask("rooms/old/state", { ...ok, status: 500 }),
      ...[ask("sync", down), ask("sync", ok)],
      ...[ask("sync", down), ask("sync", ok)],
    ]
    const back = "the API answers again"
    const gone = expect.stringContaining("does not answer")
    expect(said).toEqual([
      ...[expect.stringContaining("answered 500")],
      ...[gone, back, gone, back],
    ])
  })

  test.for<[ms: number, news: unknown]>([
    [1_500, null],
    [15_000, expect.stringContaining("the API did not answer in time")],
  ])("a room that hangs up after %i ms", async ([ms, said]) => {
    vi.useFakeTimers({ toFake: ["performance"] })
    onTestFinished(() => void vi.useRealTimers())
    const room = new AbortController()
    const app = await serve(() => {
      vi.advanceTimersByTime(ms)
      room.abort()
    })
    const { call, news } = await outbound({ api: new URL("/relay", app.url) })
    await expect(
      call(`${app.url}relay/sync`, "", room.signal),
    ).rejects.toThrow()
    await until(() => news.length, "the end of the call")
    expect(news).toEqual([said])
  })

  test.for<[status: number, type: string, hint: string | null]>([
    [401, "application/json", "RELAY_CALLBACK_SECRET"],
    [426, "application/json", "version"],
    [307, "text/plain", "does not follow redirects"],
    [404, "text/html", "is the URL right?"],
    [404, "application/json", null],
    [409, "application/json", null],
  ])(
    "a %i in %s says what to fix, if there is something",
    async ([status, type, hint]) => {
      const app = await serve((_, res) => {
        res.writeHead(status, { "content-type": type }).end()
      })
      const api = new URL("/relay", app.url)
      const { call, news } = await outbound({ api })
      await call(`${api}/sync`)
      expect(news).toEqual([hint ? expect.stringContaining(hint) : null])
    },
  )
})

describe("someone who follows a call", () => {
  /** Collects what each call reported. */
  function follow(out: Outbound) {
    const seen: string[] = []
    out.opened(({ leg, route, method, breakage }) => {
      seen.push(`${method} ${leg} ${route} ${breakage?.how ?? "whole"}`)
      return {
        sent: (bytes) => void seen.push(`sent ${bytes}`),
        answered: (status, headers) =>
          void seen.push(`${status} ${headers["content-type"]}`),
        received: (bytes) => void seen.push(`came back ${bytes}`),
        ended: (failure) => void seen.push(`ended ${failure}`),
      }
    })
    return seen
  }

  test("hears both bodies, and the caller gets everything unchanged", async () => {
    const app = await serve((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" })
      req.pipe(res)
    })
    const api = new URL("/relay", app.url)
    const { call, out } = await outbound({ api })
    const seen = follow(out)
    expect(await call(`${api}/rooms/room/state?block=doc`, "hi")).toMatchObject(
      { status: 200, body: "hi" },
    )
    expect(seen).toEqual([
      ...["POST api state whole", "sent hi", "200 text/plain"],
      ...["came back hi", "ended null"],
    ])
  })

  test("knows why the answer did not come", async () => {
    const { url, server } = await serve(() => {})
    server.close()
    const { call, out } = await outbound({ api: new URL("/relay", url) })
    const seen = follow(out)
    await call(`${url}relay/sync`, "hi")
    await call("http://example.com/sync")
    expect(seen.filter((line) => /^(POST|ended)/.test(line))).toEqual([
      ...["POST api sync whole", "ended ECONNREFUSED"],
      ...["POST nobody null whole", "ended blocked"],
    ])
  })

  test("stops hearing when asked to", async () => {
    const app = await serve((_, res) => void res.end())
    const { call, out } = await outbound({ api: new URL("/relay", app.url) })
    let heard = 0
    const stop = out.opened(() => {
      heard++
      return {}
    })
    await call(`${app.url}relay/sync`)
    stop()
    await call(`${app.url}relay/sync`)
    expect(heard).toBe(1)
  })
})

describe("a call broken on request", () => {
  async function broken(breakage: Breakage) {
    const reached: string[] = []
    const app = await serve(async (req, res) => {
      let body = ""
      for await (const piece of req) body += piece
      reached.push(body)
      res.end("stored")
    })
    const api = new URL("/relay", app.url)
    const { call, news, out } = await outbound({ api })
    out.breaks = (route) => (route === "sync" ? breakage : null)
    return {
      reached,
      news,
      call: (path: string) => call(`${api}/${path}`, "x"),
    }
  }

  test("with a status, the API never knows", async () => {
    const { call, reached, news } = await broken({ how: "status", status: 503 })
    expect((await call("sync")).status).toBe(503)
    expect(reached).toEqual([])
    // A notice that the API is down would send people after a fault they turned on themselves.
    expect(news).toEqual([])
    expect(await call("snapshot")).toMatchObject({ body: "stored" })
  })

  test("when it is slow, it arrives later, and whole", async () => {
    const { call, reached } = await broken({ how: "slow", ms: 300 })
    const began = Date.now()
    expect(await call("sync")).toMatchObject({ status: 200, body: "stored" })
    expect(Date.now() - began).toBeGreaterThanOrEqual(295)
    expect(reached).toEqual(["x"])
  })

  test("when it is lost, the API gets it and the answer does not come back", async () => {
    const { call, reached, news } = await broken({ how: "lost" })
    await expect(call("sync")).rejects.toThrow()
    expect(reached).toEqual(["x"])
    expect(news).toEqual([])
  })
})

describe("the example agent", () => {
  const said = (id: string, text: string): Message => ({
    ...{ id, seq: 1, actor: "user:ana", by: null, at: 1 },
    ...{ to: ["agent:echo"], status: "done" },
    parts: [{ type: "text", text }],
  })
  const asking = (text: string): TurnRequest => ({
    ...{ room: "room", conversation: "chat", turn: "t1" },
    ...{ agent: "agent:echo", by: "user:ana", replyTo: "m2" },
    messages: [said("m1", "older"), said("m2", text)],
  })

  test("repeats only the question, and says it is an example", () => {
    const reply = replyTo(asking("hi, how are you?"))
    expect(reply).toContain("hi, how are you?")
    expect(reply).not.toContain("older")
    expect(reply).toContain("example agent")
    expect(reply).toContain("--agent")
  })

  test("does not repeat a huge question whole", () => {
    const reply = replyTo(asking("letters ".repeat(1_000)))
    expect(reply.length).toBeLessThan(700)
  })

  test("only listens to calls signed with the secret of this folder", async () => {
    const agent = new URL("http://example-agent.invalid/relay")
    const keys = await keysIn(temporary(), "http://127.0.0.1:8790")
    const { call } = await outbound({ agent, example: exampleAgent(keys) })
    const { status } = await call(`${agent}/turn`, JSON.stringify(asking("hi")))
    expect(status).toBe(401)
  })
})
