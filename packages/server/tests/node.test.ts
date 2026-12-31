import { once } from "node:events"
import {
  Agent,
  createServer,
  type IncomingMessage,
  type RequestListener,
  request,
} from "node:http"
import type { AddressInfo } from "node:net"
import { Readable } from "node:stream"
import { text } from "node:stream/consumers"
import { MAX_CALL_BYTES } from "@netunolabs/relay-contract/calls"
import express from "express"
import fastify from "fastify"
import { afterEach, describe, expect, test, vi } from "vitest"
import { memoryStore } from "../src/memory.ts"
import { toNode, type WebHandler } from "../src/node.ts"
import { checkApi } from "../src/testing/index.ts"
import { CALLBACK_SECRET } from "./fake-relay.ts"
import { relay } from "./peer.ts"
import { wholeApi } from "./test-agent.ts"

const PATIENCE = { timeout: 10_000 }

const closing: (() => unknown)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of closing.splice(0)) await close()
})

async function serve(listener: RequestListener) {
  const server = createServer(listener).listen(0, "127.0.0.1")
  await once(server, "listening")
  closing.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, server }
}

const serveWeb = (handler: WebHandler, options = {}) =>
  serve(toNode(handler, options))

/** A body that lets one line out, and the next one only when someone allows it. */
function dripping() {
  let more = (_line: string | Error) => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("first\n"))
      more = (line) => {
        if (line instanceof Error) return controller.error(line)
        controller.enqueue(new TextEncoder().encode(line))
        controller.close()
      }
    },
  })
  return { body, more: (line: string | Error) => more(line) }
}

const readerOf = ({ body }: Response) => {
  if (!body) throw new Error("no body")
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  return { read: async () => (await reader.read()).value }
}

describe("the request", () => {
  test("arrives with the method, the path, the headers and the body, accents included", async () => {
    const { url } = await serveWeb(async (request) => {
      const { method, headers } = request
      const { pathname, search } = new URL(request.url)
      const said = [method, pathname + search, headers.get("x-id")]
      return Response.json([...said, await request.text()])
    })
    const init = { method: "POST", headers: { "x-id": "7" }, body: "café 🚀" }
    const response = await fetch(`${url}/a%2Fb?c=%C3%A3`, init)
    const want = ["POST", "/a%2Fb?c=%C3%A3", "7", "café 🚀"]
    expect(await response.json()).toEqual(want)
  })

  test("passes with a body at the limit", async () => {
    const { url } = await serveWeb(
      async (request) => new Response(await request.text()),
      { maxBytes: 10 },
    )
    const said = await fetch(url, { method: "POST", body: "0123456789" })
    expect(await said.text()).toBe("0123456789")
  })

  test.each([
    ["nobody read", 401, () => new Response("no", { status: 401 })],
    [
      "passes the limit, without giving its size",
      413,
      async (request: Request) => new Response(await request.text()),
    ],
  ])(
    "with a body that %s does not damage the connection",
    async (_name, status, handler) => {
      const { url, server } = await serveWeb(handler, { maxBytes: 100_000 })
      let connections = 0
      server.on("connection", () => {
        connections++
      })
      const agent = new Agent({ keepAlive: true, maxSockets: 1 })
      closing.push(() => agent.destroy())
      for (let i = 0; i < 3; i++) {
        const call = request(url, { agent, method: "POST" })
        for (let n = 0; n < 30; n++) call.write("a".repeat(100_000))
        call.end()
        const [response] = (await once(call, "response")) as [IncomingMessage]
        await text(response)
        expect(response.statusCode).toBe(status)
      }
      expect(connections).toBe(1)
    },
  )
})

describe("the answer", () => {
  test("carries the status, the headers and each cookie", async () => {
    const { url } = await serveWeb(() => {
      const response = new Response("hi", { status: 202 })
      response.headers.set("x-id", "7")
      for (const cookie of ["a=1", "b=2"])
        response.headers.append("set-cookie", cookie)
      return response
    })
    const response = await fetch(url)
    expect(response.status).toBe(202)
    expect(response.headers.get("x-id")).toBe("7")
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"])
    expect(await response.text()).toBe("hi")
  })

  test("goes out in pieces, without waiting for the rest", async () => {
    const { body, more } = dripping()
    const { url } = await serveWeb(() => new Response(body))
    const { read } = readerOf(await fetch(url))
    expect(await read()).toBe("first\n")
    more("second\n")
    expect(await read()).toBe("second\n")
    expect(await read()).toBeUndefined()
  })

  test("with an error midway drops the connection: it does not look like an end", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue()
    const { body, more } = dripping()
    const { url } = await serveWeb(() => new Response(body))
    const { read } = readerOf(await fetch(url))
    expect(await read()).toBe("first\n")
    const error = new Error("the database went down")
    more(error)
    await expect(read()).rejects.toThrow()
    expect(log).toHaveBeenCalledExactlyOnceWith(error)
  })

  test("to an error in the handler is a 500, and the message stays in the log", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue()
    const error = new Error("database password")
    const { url } = await serveWeb(async () => {
      throw error
    })
    const response = await fetch(url)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: "internal" })
    expect(log).toHaveBeenCalledExactlyOnceWith(error)
  })
})

describe("an answer that cannot be sent", () => {
  const used = new Response("hi")
  test.each<[string, () => unknown]>([
    ["none", () => undefined],
    ["that of a `fetch` that failed", () => Response.error()],
    ["one that was already read", async () => (await used.text()) && used],
    [
      "a header that Node does not accept",
      () => {
        const headers = new Headers({ "x-id": "7", "x-name": "a\u0001b" })
        return new Response("hi", { headers })
      },
    ],
    [
      "one from another library, with a body that is not a web stream",
      () => ({ status: 200, headers: new Headers(), body: Readable.from("a") }),
    ],
  ])("%s is a 500, and the server goes on", async (_name, answer) => {
    const log = vi.spyOn(console, "error").mockReturnValue()
    const { url } = await serveWeb(((request: Request) =>
      request.url.endsWith("/ok")
        ? new Response("hi")
        : answer()) as WebHandler)
    const response = await fetch(url)
    expect(response.status).toBe(500)
    expect(response.headers.get("x-id")).toBeNull()
    expect(await response.json()).toEqual({ code: "internal" })
    expect(log).toHaveBeenCalledOnce()
    expect(await (await fetch(`${url}/ok`)).text()).toBe("hi")
  })
})

test("an invalid header also lets go of a body that was coming in pieces", async () => {
  vi.spyOn(console, "error").mockReturnValue()
  const cancel = vi.fn()
  const { url } = await serveWeb(
    () =>
      new Response(new ReadableStream({ cancel }), {
        headers: { "x-name": "a\u0001b" },
      }),
  )
  expect((await fetch(url)).status).toBe(500)
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce(), PATIENCE)
})

test("when the app already answered, its answer goes out whole, and that of the handler is lost", async () => {
  const cancel = vi.fn()
  const handle = toNode(
    async () => new Response(new ReadableStream({ cancel })),
  )
  const { promise, resolve } = Promise.withResolvers<unknown>()
  const { url } = await serve(async (req, res) => {
    res.writeHead(503)
    res.write("too")
    await handle(req, res).then(resolve, resolve)
    res.end(" late")
  })
  const response = await fetch(url)
  expect([response.status, await response.text()]).toEqual([
    ...[503, "too late"],
  ])
  expect(await promise).toBeUndefined()
  expect(cancel).toHaveBeenCalledOnce()
})

describe("a URL that `new URL` would read in another way", () => {
  test.each([
    ["a path with `..`", { path: "/open/../turn" }],
    ["the same, in disguise", { path: "/open/%2E%2e/turn" }],
    ["a `Host` with a path", { headers: { host: "a.test/turn?" } }],
    ["a `Host` with a password", { headers: { host: "a.test@b.test" } }],
    [
      "an empty `Host`",
      { path: "/open/turn", headers: { host: "" }, setHost: false },
    ],
    ["a path with backslashes", { path: "/open\\turn" }],
    ["a path with `#`", { path: "/turn#/open" }],
    ["a proxy request", { path: "http://b.test/turn" }],
  ])(
    "%s is a 400, and the handler does not even see it",
    async (_name, change) => {
      const handler = vi.fn(() => new Response("hi"))
      const { url } = await serveWeb(handler)
      const { hostname, port } = new URL(url)
      const call = request({ hostname, port, ...change }).end()
      const [response] = (await once(call, "response")) as [IncomingMessage]
      response.resume()
      expect(response.statusCode).toBe(400)
      expect(handler).not.toHaveBeenCalled()
    },
  )

  test("dots in the middle of a name, or in the query, pass", async () => {
    const { url } = await serveWeb(({ url }) => new Response(url))
    const at = `${url}/a..b/.well-known?c=/../d`
    expect(await (await fetch(at)).text()).toBe(at)
  })
})

describe("a caller that hangs up", () => {
  test("in the middle of the answer cuts the work and lets go of the body", async () => {
    const cancelled = vi.fn()
    const signals: AbortSignal[] = []
    const { url } = await serveWeb(({ signal }) => {
      signals.push(signal)
      const body = new ReadableStream({
        start: (controller) => controller.enqueue(new Uint8Array([97])),
        cancel: cancelled,
      })
      return new Response(body)
    })
    const cut = new AbortController()
    const { read } = readerOf(await fetch(url, { signal: cut.signal }))
    expect(await read()).toBe("a")
    expect(signals[0]?.aborted).toBe(false)
    cut.abort()
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true), PATIENCE)
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce(), PATIENCE)
  })

  test("before the answer cuts the work too, and it is not an error", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue()
    let left = (_reason: unknown) => {}
    const gone = new Promise((done) => {
      left = done
    })
    const { url } = await serveWeb(async ({ signal }) => {
      await once(signal, "abort")
      left(signal.reason)
      throw signal.reason
    })
    const { hostname, port } = new URL(url)
    const call = request({ hostname, port }).end()
    call.on("error", () => {})
    await once(call, "socket")
    setTimeout(() => call.destroy(), 20)
    await expect(gone).resolves.toHaveProperty("name", "AbortError")
    expect(log).not.toHaveBeenCalled()
  })

  test("after a whole answer cuts nothing", async () => {
    const signals: AbortSignal[] = []
    const { url } = await serveWeb(({ signal }) => {
      signals.push(signal)
      return new Response("hi")
    })
    const { hostname, port } = new URL(url)
    await fetch(`http://${hostname}:${port}`, {
      headers: { connection: "close" },
    }).then((response) => response.text())
    await new Promise((done) => setTimeout(done, 20))
    expect(signals[0]?.aborted).toBe(false)
  })
})

/** A whole app behind `toNode`, with the rules it does not meet. */
function appOf() {
  const store = memoryStore()
  const { app, about } = wholeApi(store)
  const handle = toNode(relay.handler(app))
  const failing = async (url: string) => {
    const results = await checkApi({
      ...{ url, callbackSecret: CALLBACK_SECRET },
      ...{ deleteRoom: store.deleteRoom, turn: about },
    })
    return results.filter(({ outcome }) => outcome !== "ok")
  }
  return { handle, failing }
}

const PATH = "/internal/relay"

describe("the relay routes meet the contract", () => {
  test("in `node:http`", async () => {
    const { handle, failing } = appOf()
    const { url } = await serve(handle)
    expect(await failing(url)).toEqual([])
  }, 30_000)

  test("in Express, mounted on a path and before `express.json()`", async () => {
    const { handle, failing } = appOf()
    const app = express()
    app.use(PATH, handle)
    app.use(express.json())
    app.post("/other", (req, res) => void res.json(req.body))
    const { url } = await serve(app)
    expect(await failing(url + PATH)).toEqual([])
    const headers = { "content-type": "application/json" }
    const init = { method: "POST", headers, body: '{"a":1}' }
    const other = await fetch(`${url}/other`, init)
    expect(await other.json()).toEqual({ a: 1 })
  }, 30_000)

  test("in Fastify, in a scope without its parsers", async () => {
    const { handle, failing } = appOf()
    const app = fastify()
    app.register(async (scope) => {
      scope.removeAllContentTypeParsers()
      scope.addContentTypeParser("*", (_request, _body, done) => done(null))
      scope.all(`${PATH}/*`, (request, reply) => {
        reply.hijack()
        return handle(request.raw, reply.raw)
      })
    })
    app.post("/other", async ({ body }) => body)
    closing.push(() => app.close())
    const url = await app.listen({ port: 0, host: "127.0.0.1" })
    expect(await failing(url + PATH)).toEqual([])
    const headers = { "content-type": "application/json" }
    const init = { method: "POST", headers, body: '{"a":1}' }
    const other = await fetch(`${url}/other`, init)
    expect(await other.json()).toEqual({ a: 1 })
  }, 30_000)
})

describe("behind something that already read the body", () => {
  test("the error says what to change, and does not mention the signature", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue()
    const { handle, failing } = appOf()
    const app = express()
    app.use(express.json({ limit: MAX_CALL_BYTES.api }))
    app.use(PATH, handle)
    const { url } = await serve(app)
    const [signature] = await failing(url + PATH)
    expect(signature?.why).toContain("500 misconfigured")
    expect(signature?.why).toContain("before `express.json()`")
    expect(log.mock.calls[0]?.[0]).toContain("removeAllContentTypeParsers")
  })
})
