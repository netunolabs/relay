import { once } from "node:events"
import { request } from "node:http"
import { connect } from "node:net"
import { Relay } from "@netunolabs/relay-server"
import { describe, expect, onTestFinished, test } from "vitest"
import * as examples from "../src/inspect/examples.ts"
import { Desk } from "../src/inspect/http/desk.ts"
import { openDoor } from "../src/local/door.ts"
import { keysIn } from "../src/local/keys.ts"
import { Lines } from "../src/local/lines.ts"
import { freePort } from "./running.ts"
import { until } from "./tab.ts"
import { temporary } from "./temporary.ts"
import { ask, knock, LAN, serve } from "./web.ts"

async function door() {
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const said: string[] = []
  const sdk = new Relay(await keysIn(temporary(), url))
  const lines = new Lines()
  const say = (line: string) => void said.push(line)
  const { open, close } = await openDoor({ port, sdk, lines, say })
  onTestFinished(close)
  const desk = new Desk({ status: async () => examples.status })
  const openTo = (relay: URL) => open({ relay, desk })
  return { open: openTo, port, url, said }
}

const upgrade = (host: string, headers = "") =>
  `GET /rooms/room HTTP/1.1\r\nhost: ${host}\r\nconnection: Upgrade\r\nupgrade: websocket\r\n${headers}\r\n`

const good = JSON.stringify({ room: "room", user: "ana" })
const ticket = (
  url: string,
  headers: Record<string, string> = {},
  body = good,
) => ask(`${url}/_dev/ticket`, { method: "POST", headers, body })

describe("the development ticket", () => {
  test("opens the room asked for, with the name and the level asked for", async () => {
    const { url } = await door()
    const { status, body } = await ticket(url)
    expect(status).toBe(200)
    expect(JSON.parse(body)).toMatchObject({
      ...{ room: "room", level: "write", url: url.replace("http", "ws") },
      ticket: expect.any(String),
    })
    const read = { room: "room", user: "ana", name: "Ana", level: "read" }
    const said = await ticket(url, {}, JSON.stringify(read))
    expect(JSON.parse(said.body)).toMatchObject({ level: "read" })
  })

  test("can be read by a page of this computer, on any port", async () => {
    const { url } = await door()
    for (const origin of [
      "http://localhost:5173",
      "http://127.0.0.1:3000",
      "http://acme.localhost:3000",
    ]) {
      const { status, headers } = await ticket(url, { origin })
      expect([status, headers["access-control-allow-origin"]]).toEqual([
        ...[200, origin],
      ])
      const asked = await ask(`${url}/_dev/ticket`, {
        ...{ method: "OPTIONS", headers: { origin } },
      })
      expect([asked.status, asked.headers]).toMatchObject([
        ...[204, { "access-control-allow-headers": "content-type" }],
      ])
    }
  })

  test.for([
    "https://evil.com",
    "http://localhost.evil.com",
    "http://127.0.0.1.nip.io",
    "null",
  ])("is not given to a page of %s", async (origin) => {
    const { url } = await door()
    for (const method of ["POST", "OPTIONS"]) {
      const { status, headers, body } = await ask(`${url}/_dev/ticket`, {
        ...{ method, headers: { origin }, body: good },
      })
      expect(status).toBe(403)
      expect(headers).not.toHaveProperty("access-control-allow-origin")
      expect(body).not.toContain("ticket")
    }
  })

  test("nor to a site whose DNS now points here", async () => {
    const { url, port } = await door()
    const host = `evil.com:${port}`
    // To the browser it is the same origin: a GET has no `Origin`, and a POST carries the site's.
    const origin = `http://${host}`
    for (const more of [{}, { origin }] as Record<string, string>[]) {
      const { status, body } = await ticket(url, { host, ...more })
      expect(status).toBe(403)
      expect(body).not.toContain("ticket")
    }
  })

  test.for<[body: string, code: string]>([
    ["", "malformed"],
    ["{", "malformed"],
    ["[]", "malformed"],
    [`{"room":"${"a".repeat(20_000)}"}`, "malformed"],
    ["{}", "bad_request"],
    ['{"room":"room"}', "bad_request"],
    ['{"room":"a room","user":"ana"}', "bad_request"],
    ['{"room":"room","user":"ana maria"}', "bad_request"],
    ['{"room":"room","user":"ana","level":"admin"}', "bad_request"],
    ['{"room":"room","user":"ana","name":7}', "bad_request"],
  ])("is refused with a code: %s", async ([body, code]) => {
    const { url } = await door()
    const said = await ticket(url, {}, body)
    expect([said.status, JSON.parse(said.body).code]).toEqual([400, code])
  })

  test("says what is wrong with the name you typed", async () => {
    const { url } = await door()
    const { body } = await ticket(url, {}, '{"room":"room","user":"ana m"}')
    expect(JSON.parse(body).message).toContain("`user`")
  })

  test("tells the terminal, once, which page cannot enter", async () => {
    const { url, port, open, said } = await door()
    const relay = await serve(() => {})
    relay.server.on("upgrade", (_, socket) => socket.end())
    open(relay.url)
    await ticket(url, { origin: "http://localhost:5173" })
    expect(said).toEqual([])
    const origin = "http://192.168.0.7:5173"
    await ticket(url, { origin })
    expect(said).toEqual([expect.stringContaining(origin)])
    for (const from of [origin, "https://evil.com"]) {
      const socket = connect(port, "127.0.0.1")
      socket.write(upgrade(`127.0.0.1:${port}`, `origin: ${from}\r\n`))
      socket.resume()
      await once(socket, "close")
    }
    expect(said).toHaveLength(2)
    expect(said[1]).toContain("https://evil.com")
  })

  test("only takes a POST", async () => {
    const { url } = await door()
    expect((await ask(`${url}/_dev/ticket`)).status).toBe(405)
  })
})

describe("everything else", () => {
  test("goes to the relay as it came, and the answer comes back the same way", async () => {
    const { url, open } = await door()
    const relay = await serve((req, res) => {
      res.writeHead(418, { "x-from": "relay" })
      req.pipe(res)
    })
    open(relay.url)
    const said = await ask(`${url}/rooms/room?a=1`, {
      ...{ method: "PUT", body: "body" },
    })
    expect(said).toMatchObject({ status: 418, body: "body" })
    expect(said.headers["x-from"]).toBe("relay")
  })

  test("what belongs to the CLI does not reach the relay", async () => {
    const { url, open } = await door()
    let calls = 0
    const relay = await serve((_, res) => {
      calls++
      res.end()
    })
    open(relay.url)
    expect((await ask(`${url}/_dev/other`)).status).toBe(404)
    expect((await ticket(url)).status).toBe(200)
    expect(calls).toBe(0)
  })

  test("a request that comes before the relay starts waits for it", async () => {
    const { url, open } = await door()
    const early = ask(`${url}/healthz`)
    const relay = await serve((_, res) => void res.end("ok"))
    open(relay.url)
    expect((await early).body).toBe("ok")
  })

  test("a tab that goes away before the relay starts does not crash the door", async () => {
    const { url, port, open } = await door()
    const socket = connect(port, "127.0.0.1")
    await once(socket, "connect")
    socket.write(upgrade(`127.0.0.1:${port}`))
    await new Promise((done) => setTimeout(done, 50))
    socket.resetAndDestroy()
    await new Promise((done) => setTimeout(done, 50))
    const relay = await serve((_, res) => void res.end("ok"))
    open(relay.url)
    expect((await ask(`${url}/healthz`)).body).toBe("ok")
  })

  test("a URL that cannot be read is a 400", async () => {
    const { port } = await door()
    const socket = connect(port, "127.0.0.1").setEncoding("utf8")
    socket.write(`GET // HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\n\r\n`)
    const [said] = await once(socket, "data")
    expect(said).toMatch(/^HTTP\/1.1 400 /)
    socket.destroy()
  })

  test("an answer that comes bit by bit arrives bit by bit", async () => {
    const { url, open } = await door()
    const { promise, resolve } = Promise.withResolvers<void>()
    const relay = await serve(async (_, res) => {
      res.write("one")
      await promise
      res.end("two")
    })
    open(relay.url)
    const res = await fetch(url)
    const reader = res.body?.getReader()
    const first = await reader?.read()
    expect(new TextDecoder().decode(first?.value)).toBe("one")
    resolve()
    const second = await reader?.read()
    expect(new TextDecoder().decode(second?.value)).toBe("two")
  })

  test("a caller that gives up midway closes the other side too", async () => {
    const { url, open } = await door()
    let isCut = false
    const relay = await serve((_, res) => {
      res.write("one")
      res.once("close", () => {
        isCut = true
      })
    })
    open(relay.url)
    const asked = request(url).on("error", () => {})
    asked.end()
    await once(asked, "response")
    asked.destroy()
    await until(() => isCut, "the relay knows")
  })

  test("and so does one that gives up before it hears anything", async () => {
    const { url, open } = await door()
    const { promise: cut, resolve } = Promise.withResolvers<void>()
    const { promise: heard, resolve: hear } = Promise.withResolvers<void>()
    const relay = await serve((_, res) => {
      hear()
      res.once("close", resolve)
    })
    open(relay.url)
    const asked = request(url).on("error", () => {})
    asked.end()
    await heard
    asked.destroy()
    await cut
  })

  test("a WebSocket passes in both directions, and both sides drop together", async () => {
    const { url, port, open } = await door()
    const relay = await serve(() => {})
    relay.server.on("upgrade", (req, socket) => {
      socket.write(`HTTP/1.1 101 ok\r\n\r\n${req.headers["x-a"]};`)
      socket.once("data", (said: Buffer) => socket.end(`echo ${said}`))
    })
    open(relay.url)
    const socket = connect(port, "127.0.0.1").setEncoding("utf8")
    let said = ""
    socket.on("data", (piece: string) => {
      said += piece
    })
    socket.write(upgrade(new URL(url).host, "x-a: b\r\n"))
    await until(() => said.endsWith("b;"), "the handshake")
    socket.write("hi")
    await once(socket, "close")
    expect(said).toContain("echo hi")
  })
})

test.skipIf(!LAN)("another machine cannot reach the door", async () => {
  const { port } = await door()
  await expect(knock(port)).rejects.toMatchObject({ code: "ECONNREFUSED" })
})

describe("a port in use", () => {
  test("is named, with a free one to use instead", async () => {
    const { port } = await door()
    const keys = await keysIn(temporary(), "http://127.0.0.1:1")
    const sdk = new Relay(keys)
    const again = openDoor({ port, sdk, lines: new Lines(), say() {} })
    await expect(again).rejects.toThrow(`port ${port} is already in use`)
    await expect(again).rejects.toThrow(/--port \d+$/)
  })
})
