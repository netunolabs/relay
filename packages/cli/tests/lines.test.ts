import { once } from "node:events"
import { createServer, request } from "node:http"
import { connect, type Socket } from "node:net"
import { describe, expect, onTestFinished, test } from "vitest"
import { type Line, Lines } from "../src/local/lines.ts"
import { until } from "./tab.ts"

const CLAIMS = { sub: "user:ana", name: "Ana", room: "room" }
const TICKET = `e30.${Buffer.from(JSON.stringify(CLAIMS)).toString("base64url")}.signature`
const HEAD = [
  "GET /rooms/room?conversation=chat HTTP/1.1",
  "host: relay",
  "connection: Upgrade",
  "upgrade: websocket",
  `sec-websocket-protocol: realtime.v1, ${TICKET}`,
]
const SWITCH = "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n\r\n"

const portOf = (server: ReturnType<typeof createServer>): number => {
  const address = server.address()
  if (!address || typeof address === "string")
    throw new Error("the server has no port")
  return address.port
}

/** A tab that knocks at the door of the relay, over real TCP. */
async function knock(hear: (lines: Lines) => void) {
  const relay = createServer().listen(0, "127.0.0.1")
  const lines = new Lines()
  hear(lines)
  const door = createServer().listen(0, "127.0.0.1")
  await Promise.all([once(relay, "listening"), once(door, "listening")])
  const to = new URL(`http://127.0.0.1:${portOf(relay)}`)
  door.on("upgrade", (req, socket, head) => {
    lines.connect(req, socket, head, to)
  })
  const upgraded = once(relay, "upgrade") as Promise<[unknown, Socket]>
  const tab = connect(portOf(door), "127.0.0.1")
  tab.on("error", () => {})
  tab.write(`${HEAD.join("\r\n")}\r\n\r\n`)
  onTestFinished(() => {
    tab.destroy()
    for (const server of [relay, door]) {
      server.close()
      server.closeAllConnections()
    }
  })
  return { tab, lines, upgraded }
}

/** The same tab, already inside the room. */
async function wire(hear: (lines: Lines) => void = () => {}) {
  const { tab, lines, upgraded } = await knock(hear)
  const [, room] = await upgraded
  room.on("error", () => {})
  // On a Node server, the end of the other side only closes half.
  room.once("end", () => room.end())
  room.write(SWITCH)
  const heard = { tab: "", room: "" }
  tab.on("data", (bytes) => {
    heard.tab += bytes
  })
  room.on("data", (bytes) => {
    heard.room += bytes
  })
  await until(() => heard.tab === SWITCH, "the handshake")
  onTestFinished(() => void room.destroy())
  const [line] = lines.all
  if (!line) throw new Error("the connection is missing")
  return { tab, room, heard, line, lines }
}

function copy(line: Line) {
  const copied = { sent: "", received: "", isClosed: false }
  const stop = line.watch({
    sent: (bytes) => {
      copied.sent += bytes
    },
    received: (bytes) => {
      copied.received += bytes
    },
    closed: () => {
      copied.isClosed = true
    },
  })
  return { copied, stop }
}

describe("a connection that goes through the door", () => {
  test("has a short id, the room, and the person that the ticket names", async () => {
    const began = Date.now()
    const { line, lines } = await wire()
    expect(line.id).toBe("c1")
    expect([line.path, line.room]).toEqual([
      "/rooms/room?conversation=chat",
      "room",
    ])
    expect([line.person, line.claims]).toEqual(["user:ana", CLAIMS])
    expect(lines.find("c1")).toBe(line)
    expect(line.at).toBeGreaterThanOrEqual(began)
    expect(line.at).toBeLessThanOrEqual(Date.now())
  })

  test("with an odd path or a broken ticket does not crash the door", async () => {
    const lines = new Lines()
    const relay = createServer((_, res) => res.end()).listen(0, "127.0.0.1")
    const door = createServer().listen(0, "127.0.0.1")
    await Promise.all([once(relay, "listening"), once(door, "listening")])
    const to = new URL(`http://127.0.0.1:${portOf(relay)}`)
    door.on("upgrade", (req, socket, head) => {
      lines.connect(req, socket, head, to)
    })
    onTestFinished(() => {
      for (const server of [relay, door]) {
        server.close()
        server.closeAllConnections()
      }
    })
    const seen: Line[] = []
    lines.opened((line) => void seen.push(line))
    for (const path of ["/rooms/%", "/rooms/a%20b", "/other"]) {
      const asked = request({
        ...{ port: portOf(door), host: "127.0.0.1", path, agent: false },
        headers: {
          ...{ connection: "Upgrade", upgrade: "websocket" },
          "sec-websocket-protocol": "realtime.v1, a.b.c",
        },
      })
      asked.on("error", () => {})
      asked.end()
      await until(() => seen.at(-1)?.path === path, path)
      asked.destroy()
    }
    expect(seen.map(({ room, person }) => [room, person])).toEqual(
      Array(3).fill([null, null]),
    )
  })

  test("shows a watcher both directions, from the handshake to the end", async () => {
    const copies: ReturnType<typeof copy>[] = []
    const { tab, room, heard, lines } = await wire((all) => {
      all.opened((line) => void copies.push(copy(line)))
    })
    tab.write("from the tab")
    room.write("from the room")
    await until(() => heard.room && heard.tab !== SWITCH, "both messages")
    const { copied } = copies[0] ?? {}
    expect(copied?.sent).toBe(`${HEAD.join("\r\n")}\r\n\r\nfrom the tab`)
    expect(copied?.received).toBe(`${SWITCH}from the room`)
    tab.end()
    await until(() => copied?.isClosed, "the end")
    expect(lines.all).toEqual([])
  })

  test("with one side silent for long, fills no memory and loses nothing", async () => {
    const { tab, room, heard } = await wire()
    tab.pause()
    const piece = "x".repeat(1_000_000)
    for (let i = 0; i < 20; i++) room.write(piece)
    await new Promise((done) => setTimeout(done, 200))
    expect(room.writableLength).toBeGreaterThan(5_000_000)
    tab.resume()
    await until(() => heard.tab.length >= 20_000_000, "everything arrives")
    expect(heard.tab.length).toBe(20_000_000 + SWITCH.length)
  })

  test("cut, both sides drop, without a close", async () => {
    const { tab, room, heard, line } = await wire()
    const { copied } = copy(line)
    line.cut()
    await Promise.all([once(tab, "close"), once(room, "close")])
    await until(() => copied.isClosed, "the watcher knows")
    expect(heard.room).toBe("")
  })

  test("frozen, waits, and a side that closes meanwhile still delivers everything", async () => {
    const { tab, room, heard, line } = await wire()
    line.freeze(true)
    tab.write("before leaving")
    tab.end()
    room.write("nothing")
    await new Promise((done) => setTimeout(done, 100))
    expect([heard.room, heard.tab, room.readableEnded]).toEqual([
      "",
      SWITCH,
      false,
    ])
    line.freeze(false)
    await until(() => room.readableEnded, "the end reaches the room")
    expect(heard.room).toBe("before leaving")
  })

  test("frozen before it enters the room, goes away with the tab that gives up", async () => {
    const { tab, lines } = await knock((all) => {
      all.opened((line) => line.freeze(true))
    })
    await until(() => lines.all.length, "it reaches the door")
    await new Promise((done) => setTimeout(done, 100))
    expect(lines.all).toHaveLength(1)
    tab.end()
    await until(() => !lines.all.length, "the door notices")
  })

  test("delayed, brings nothing early, keeps the order, and ends last", async () => {
    const { tab, room, heard, line } = await wire()
    const { copied } = copy(line)
    line.slow({ ms: 150, jitter: 100 })
    const began = Date.now()
    for (let i = 0; i < 30; i++) {
      tab.write(`${i} `)
      await new Promise((done) => setTimeout(done, 3))
    }
    tab.end()
    await until(() => heard.room, "the first piece")
    expect(Date.now() - began).toBeGreaterThan(45)
    await until(() => room.readableEnded, "the end")
    const all = Array.from({ length: 30 }, (_, i) => `${i} `).join("")
    expect([heard.room, copied.sent]).toEqual([all, all])
  })

  test("with the latency off, brings what was on its way at once", async () => {
    const { tab, heard, line } = await wire()
    const { copied } = copy(line)
    line.slow({ ms: 60_000, jitter: 0 })
    tab.write("on its way")
    await new Promise((done) => setTimeout(done, 50))
    expect([heard.room, copied.sent]).toEqual(["", ""])
    line.slow(null)
    await until(() => heard.room === "on its way", "it arrives")
  })
})
