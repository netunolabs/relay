import { once } from "node:events"
import { mkdirSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { join } from "node:path"
import { Relay, RelayError } from "@netunolabs/relay-server"
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest"
import * as examples from "../../src/inspect/examples.ts"
import { Desk } from "../../src/inspect/http/desk.ts"
import { pageFile } from "../../src/inspect/http/page.ts"
import {
  ACT_HEADER,
  type LiveMessage,
  type Source,
} from "../../src/inspect/protocol.ts"
import { openDoor } from "../../src/local/door.ts"
import { keysIn } from "../../src/local/keys.ts"
import { Lines } from "../../src/local/lines.ts"
import { Problem } from "../../src/problem.ts"
import { freePort } from "../running.ts"
import { until } from "../tab.ts"
import { temporary } from "../temporary.ts"
import { ask, serve } from "../web.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const SQL = { room: "room", of: "room", query: "SELECT 1" }
const HOSTILE = '<img src=x onerror="alert(1)">'

/** A source that notes what it is asked and answers with the examples of the contract. */
function example() {
  const asked: unknown[][] = []
  const ears = new Set<(message: LiveMessage) => void>()
  const say = <T>(name: string, answer: T) => {
    return async (...args: unknown[]): Promise<T> => {
      asked.push([name, ...args])
      return answer
    }
  }
  const source: Source = {
    status: say("status", examples.status),
    rooms: say("rooms", { rooms: examples.rooms, hasMore: false }),
    info: say("info", examples.info),
    conversation: say("conversation", examples.conversation),
    history: say("history", { messages: [] }),
    tables: say("tables", { tables: examples.tables }),
    frames: say("frames", { rows: examples.frames, hasMore: false }),
    frame: say("frame", examples.frame),
    metrics: say("metrics", { metrics: examples.metrics }),
    sql: say("sql", examples.sql),
    chaos: {
      provoke: say("chaos", examples.chaos),
      faults: () => examples.faults,
      changed: () => () => {},
    },
    live(hear) {
      ears.add(hear)
      return () => void ears.delete(hear)
    },
  }
  return { source, asked, ears }
}

async function door(change: Partial<Source> = {}) {
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const sdk = new Relay(await keysIn(temporary(), url))
  const { source, asked, ears } = example()
  const options = { port, sdk, lines: new Lines(), say() {} }
  const { open, close } = await openDoor(options)
  onTestFinished(close)
  const relay = await serve((_, res) => void res.end("relay"))
  open({ relay: relay.url, desk: new Desk({ ...source, ...change }) })
  const get = async (path: string, headers = {}) => {
    const said = await ask(`${url}/_inspect${path}`, { headers })
    return { ...said, json: () => JSON.parse(said.body) }
  }
  const post = (path: string, body: unknown, headers = {}) =>
    ask(`${url}/_inspect${path}`, {
      ...{ method: "POST", body: JSON.stringify(body) },
      headers: { [ACT_HEADER]: "1", ...headers },
    })
  return { url, port, get, post, asked, ears }
}

/** Asks for a WebSocket with any headers, and returns the status. */
async function knock(port: number, path: string, headers: object = {}) {
  const socket = connect(port, "127.0.0.1").setEncoding("utf8")
  onTestFinished(() => void socket.destroy())
  const lines = Object.entries({
    ...{ host: `127.0.0.1:${port}`, connection: "Upgrade" },
    ...{ upgrade: "websocket", "sec-websocket-version": "13" },
    ...{ "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers },
  }).map(([name, value]) => `${name}: ${value}`)
  socket.write(`GET ${path} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`)
  const [said] = (await once(socket, "data")) as [string]
  return { status: Number(said.split(" ")[1]), said }
}

describe("who can see the screen", () => {
  const PATHS = [
    ...["/_inspect", "/_inspect/assets/a.js", "/_inspect/api/status"],
    ...["/_inspect/api/nothing", "/_dev/ticket", "/_dev/other"],
  ]
  const outsiders = (port: number): [why: string, headers: object][] => [
    ["the DNS of a site that points here", { host: `evil.com:${port}` }],
    [
      "the same, in a request that carries its origin",
      { host: `evil.com:${port}`, origin: `http://evil.com:${port}` },
    ],
    ["another site", { origin: "https://evil.com" }],
    ["a similar name", { host: `127.0.0.1.nip.io:${port}` }],
    ["a file opened in the browser", { origin: "null" }],
    [
      "an image on another site",
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" },
    ],
  ]

  test("no route answers an outsider", async () => {
    const { url, port, asked } = await door()
    for (const [why, headers] of outsiders(port))
      for (const path of PATHS)
        for (const method of ["GET", "POST", "OPTIONS"]) {
          const said = await ask(`${url}${path}`, {
            method,
            headers: { [ACT_HEADER]: "1", ...headers },
          })
          expect([why, path, method, said.status]).toEqual([
            ...[why, path, method, 403],
          ])
          expect(said.headers).not.toHaveProperty("access-control-allow-origin")
        }
    expect(asked).toEqual([])
  })

  test("nor does the WebSocket", async () => {
    const { port, ears } = await door()
    for (const [why, headers] of outsiders(port))
      for (const path of ["/_inspect/live", "/_dev/ticket", "/_dev/other"]) {
        const { status } = await knock(port, path, headers)
        expect([why, path, status]).toEqual([why, path, 403])
      }
    expect(ears.size).toBe(0)
  })

  test("another page of this computer cannot hear the live channel", async () => {
    const { port, ears } = await door()
    const live = (origin: string) => knock(port, "/_inspect/live", { origin })
    expect((await live("http://localhost:3000")).status).toBe(403)
    expect(ears.size).toBe(0)
    expect((await live(`http://127.0.0.1:${port}`)).status).toBe(101)
    expect(ears.size).toBe(1)
  })

  test("a link on another site opens the page, and not what the page asks for", async () => {
    const { get, asked } = await door()
    const from = (site: string, mode: string) => ({
      ...{ "sec-fetch-site": site, "sec-fetch-mode": mode },
    })
    const link = from("cross-site", "navigate")
    expect((await get("", link)).status).not.toBe(403)
    // An iframe, and an image on a page of this computer.
    for (const headers of [link, from("same-site", "no-cors")])
      expect((await get("/api/rooms/room/info", headers)).status).toBe(403)
    expect(asked).toEqual([])
    for (const headers of [
      from("same-origin", "cors"),
      from("none", "navigate"),
    ])
      expect((await get("/api/status", headers)).status).toBe(200)
  })

  test("a POST without our header changes nothing", async () => {
    const { url, asked } = await door()
    const headers = [
      ...[{}, { "content-type": "text/plain" }],
      { "content-type": "application/x-www-form-urlencoded" },
    ] as Record<string, string>[]
    for (const path of ["sql", "chaos"])
      for (const more of headers) {
        const said = await ask(`${url}/_inspect/api/${path}`, {
          ...{ method: "POST", headers: more, body: JSON.stringify(SQL) },
        })
        expect(said.status).toBe(403)
        expect(JSON.parse(said.body).code).toBe("forbidden")
      }
    expect(asked).toEqual([])
  })

  test("and the browser is not given permission to send it", async () => {
    const { url } = await door()
    const { status, headers } = await ask(`${url}/_inspect/api/chaos`, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-headers": ACT_HEADER,
      },
    })
    expect(status).toBe(405)
    expect(headers).not.toHaveProperty("access-control-allow-origin")
    expect(headers).not.toHaveProperty("access-control-allow-headers")
  })
})

describe("the routes", () => {
  test("carry to the source what the URL says", async () => {
    const { get, post, asked } = await door()
    await get("/api/rooms/acme%3Adoc%2F1/info")
    await get("/api/rooms/room%3A1/info")
    await get("/api/rooms/room/conversations/chat/history?before=9&max=5")
    await get("/api/rooms/room/tables?of=archive")
    await get("/api/frames?room=room&type=doc%3Aedit&max=999999&nothing=1")
    await get("/api/frames/7")
    await post("/api/sql", { ...SQL, more: 1 })
    await post("/api/chaos", { do: "hibernate", room: "room" })
    expect(asked.slice(-7)).toEqual([
      ["info", "room:1"],
      ["history", "room", "chat", { before: 9, max: 5 }],
      ["tables", "room", "archive"],
      ["frames", { room: "room", type: "doc:edit", max: 5_000 }],
      ["frame", 7],
      ["sql", SQL],
      ["chaos", { do: "hibernate", room: "room" }],
    ])
  })

  test.for<[path: string, status: number, code: string]>([
    ["/api/nothing", 404, "not_found"],
    ["/api/rooms/a%20room/info", 400, "bad_request"],
    ["/api/rooms/%E0%A4%A/info", 404, "not_found"],
    ["/api/rooms/room/conversations/a%20b", 400, "bad_request"],
    ["/api/rooms/room/tables", 400, "bad_request"],
    ["/api/frames/x", 400, "bad_request"],
    ["/api/frames?max=-1", 400, "bad_request"],
    ["/api/sql", 405, "bad_method"],
    ["/api/calls", 404, "not_here"],
  ])("answer %s with %i", async ([path, status, code]) => {
    const { get } = await door()
    const said = await get(path)
    expect([said.status, said.json().code]).toEqual([status, code])
    expect(said.json().message).toEqual(expect.any(String))
  })

  test.for<[body: string, status: number]>([
    ["", 400],
    ["[]", 400],
    ['{"room":"room","of":"room"}', 400],
    ['{"room":"room","of":"other","query":"SELECT 1"}', 400],
    [JSON.stringify({ ...SQL, query: "x".repeat(200_000) }), 413],
  ])("refuse %j as SQL", async ([body, status]) => {
    const { url, asked } = await door()
    const said = await ask(`${url}/_inspect/api/sql`, {
      ...{ method: "POST", headers: { [ACT_HEADER]: "" }, body },
    })
    expect(said.status).toBe(status)
    expect(asked).toEqual([])
  })

  test("turn an error into one line, and the server goes on", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    const { get, post } = await door({
      info: () => Promise.reject(new RelayError("timeout", "it took too long")),
      rooms: () => Promise.reject(new Error("it broke")),
      chaos: {
        provoke: () => Promise.reject(new Problem("the room does not exist")),
        faults: () => [],
        changed: () => () => {},
      },
    })
    const info = await get("/api/rooms/room/info")
    expect([info.status, info.json().code]).toEqual([502, "timeout"])
    expect((await get("/api/rooms")).status).toBe(500)
    expect(spy).toHaveBeenCalledOnce()
    const chaos = await post("/api/chaos", { do: "crash", room: "x" })
    expect([chaos.status, JSON.parse(chaos.body)]).toEqual([
      ...[400, { code: "refused", message: "the room does not exist" }],
    ])
    expect((await get("/api/status")).status).toBe(200)
  })

  test("carry what came from outside as data, and never as a page", async () => {
    const { get } = await door({
      lines: async () => ({
        lines: examples.lines.map((line) => ({
          ...line,
          ...{ path: `/rooms/${HOSTILE}`, name: HOSTILE },
        })),
      }),
    })
    const { headers, json } = await get("/api/lines")
    expect(json().lines[0]).toMatchObject({ name: HOSTILE })
    expect(headers).toMatchObject({
      "content-type": "application/json",
      "x-content-type-options": "nosniff",
    })
    const bad = await get(`/api/rooms/${encodeURIComponent(HOSTILE)}/info`)
    expect(bad.headers["content-type"]).toBe("application/json")
    expect(bad.json().message).toContain(HOSTILE)
  })
})

describe("the page", () => {
  test("only runs what came from here, and does not open inside another page", async () => {
    const { get } = await door()
    for (const path of ["", "/", "/api/status", "/assets/nothing.js"]) {
      const { headers } = await get(path)
      const policy = `${headers["content-security-policy"]}`
      expect(policy).toContain("default-src 'none'")
      expect(policy).toContain("script-src 'self'")
      expect(policy).toContain("frame-ancestors 'none'")
      expect(policy).not.toMatch(/unsafe|data:|\*|http/)
      expect(headers).toMatchObject({
        ...{ "cache-control": "no-store", "referrer-policy": "no-referrer" },
        "cross-origin-resource-policy": "same-origin",
      })
    }
  })

  test("gives the files of its folder, and no other", async () => {
    const root = temporary()
    const place = join(root, "screen")
    mkdirSync(join(place, "assets"), { recursive: true })
    writeFileSync(join(place, "index.html"), "the screen")
    writeFileSync(join(place, "assets", "a-B_1.js"), "1")
    writeFileSync(join(place, "assets", "a.map"), "{}")
    writeFileSync(join(root, "secret.js"), "no")
    const read = async (path: string) => {
      const file = await pageFile(path, place)
      return file && [file.type.split(";")[0], file.data.toString()]
    }
    expect(await read("")).toEqual(["text/html", "the screen"])
    expect(await read("/")).toEqual(["text/html", "the screen"])
    expect(await read("/assets/a-B_1.js")).toEqual(["text/javascript", "1"])
    for (const path of [
      ...["/../secret.js", "/assets/../../secret.js", "/assets/a.map"],
      ...["/..%2Fsecret.js", "//secret.js", "/assets", "/nothing.js"],
    ])
      expect(await read(path)).toBeNull()
  })
})

describe("the live channel", () => {
  const open = async (url: string) => {
    const socket = new WebSocket(`${url.replace("http", "ws")}/_inspect/live`)
    const heard: LiveMessage[] = []
    socket.addEventListener("message", ({ data }) => {
      heard.push(JSON.parse(data))
    })
    await once(socket, "open")
    return { socket, heard }
  }

  test("carries each message whole, of any size and with accents", async () => {
    const { url, ears } = await door()
    const { heard } = await open(url)
    const [ear] = ears
    const all = [10, 200, 70_000].map((size): LiveMessage => {
      const [row] = examples.logs
      if (!row) throw new Error("the example is missing")
      return { t: "logs", rows: [{ ...row, message: "ç".repeat(size) }] }
    })
    for (const message of all) ear?.(message)
    await until(() => heard.length === all.length, "all three")
    expect(heard).toEqual(all)
  })

  test("a screen that closes stops hearing, and the door does not crash", async () => {
    const { url, ears, get } = await door()
    const { socket } = await open(url)
    expect(ears.size).toBe(1)
    socket.close()
    await once(socket, "close")
    await until(() => !ears.size, "the source knows")
    expect((await get("/api/status")).status).toBe(200)
  })

  test("a screen that does not read fills no memory, and reads everything again when it is back", async () => {
    const { source, ears } = example()
    const live = (hear: (message: LiveMessage) => void) => {
      const { status, lines, faults } = examples
      hear({ t: "hello", status, lines, faults })
      return source.live?.(hear) ?? (() => {})
    }
    const { port } = await door({ live })
    const socket = connect(port, "127.0.0.1")
    onTestFinished(() => void socket.destroy())
    socket.write(
      `GET /_inspect/live HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-key: eA==\r\n\r\n`,
    )
    await until(() => ears.size, "the handshake")
    socket.pause()
    const [log, line] = [examples.logs[0], examples.lines[0]]
    if (!log || !line) throw new Error("the example is missing")
    const big = "x".repeat(1_000_000)
    const before = process.memoryUsage().external
    for (const ear of ears)
      for (let i = 0; i < 100; i++) {
        ear({ t: "logs", rows: [{ ...log, message: big }] })
        ear({ t: "lines", lines: [{ ...line, path: big }] })
      }
    expect(process.memoryUsage().external - before).toBeLessThan(40_000_000)

    let hellos = 0
    socket.on("data", (bytes) => {
      if (bytes.includes('"t":"hello"')) hellos++
    })
    socket.resume()
    await until(() => hellos === 2, "the second start")
    expect(ears.size).toBe(1)
  })
})
