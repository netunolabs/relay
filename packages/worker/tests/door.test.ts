import { isRoom, SUBPROTOCOL } from "@netunolabs/relay-contract"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { describe, expect, it, test } from "vitest"
import entry from "../src/index.ts"
import {
  callRelay,
  env,
  mockApi,
  refusal,
  ticket,
  wiki,
  worker,
} from "./harness.ts"

/** The same Worker, with another configuration. */
const ask = (url: string, init: RequestInit = {}, change: object = {}) =>
  entry.fetch(new Request(url, init) as never, { ...env, ...change } as never)

/** Offers these protocols, and says which one came back and how the door answered. */
async function knock(name: string, offer: string, change: object = {}) {
  const res = await ask(
    `https://relay.test/rooms/${encodeURIComponent(name)}`,
    { headers: { upgrade: "websocket", "sec-websocket-protocol": offer } },
    change,
  )
  const { promise, resolve } = Promise.withResolvers<object>()
  const ws = res.webSocket as unknown as WebSocket
  const protocol = res.headers.get("sec-websocket-protocol")
  ws.addEventListener("message", () => resolve({ protocol, in: true }))
  ws.addEventListener("close", ({ code, reason }) =>
    resolve({ protocol, code, reason }),
  )
  ws.accept()
  return promise
}

describe("what arrives without encryption", () => {
  test.each(["/healthz", "/rooms/test:a", "/internal/kick", "/", "/other"])(
    "does not enter %s",
    async (path) => {
      const res = await worker.fetch(`http://relay.test${path}`)
      expect([res.status, await res.text()]).toEqual([403, "https only"])
    },
  )

  it("nor with a good ticket, which stays unused", async () => {
    mockApi()
    const name = `test:${crypto.randomUUID()}`
    const token = await ticket(name, "user:ana")
    const headers = {
      upgrade: "websocket",
      "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
    }
    const res = await worker.fetch(`http://relay.test/rooms/${name}`, {
      headers,
    })
    expect(res.status).toBe(403)
    expect(res.webSocket).toBeNull()
    expect(await refusal(name, token)).toBeNull()
  })

  it("nor with a good signature", async () => {
    const url = "http://relay.test/internal/rooms/test:a/info"
    const headers = await signedHeaders(env.INTERNAL_SECRET, "POST", url, "{}")
    const init = { method: "POST", headers, body: "{}" }
    expect((await worker.fetch(url, init)).status).toBe(403)
  })

  it("enters on a developer's machine, where the relay is http", async () => {
    const local = { PUBLIC_URL: "http://127.0.0.1:8790" }
    const res = await ask("http://127.0.0.1:8790/healthz", {}, local)
    expect(res.status).toBe(200)
  })
})

describe("the rooms of an app that uses the relay", () => {
  const rooms = ["wiki:acme:1", "thread:acme:1", "ws:acme", "room", "test"]

  test.each(rooms)(
    "%s does not open without an API, not even with a ticket",
    async (room) => {
      const offer = `${SUBPROTOCOL}, ${await ticket(room, "user:ana")}`
      expect(await knock(room, offer, { CALLBACK_URL: "" })).toEqual({
        ...{ protocol: SUBPROTOCOL, code: 4500, reason: "CALLBACK_URL" },
      })
    },
  )

  it("when closed, have nobody to kick", async () => {
    const res = await callRelay("kick", {
      who: ["user:ana"],
      rooms,
      at: Date.now(),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ rooms: rooms.length, closed: 0 })
  })

  test.each([
    "",
    ":acme",
    "-acme",
    " wiki:acme",
    "wiki:acme ",
    "wiki/acme",
    "wiki:café",
    "wiki:a%2Fb",
    "x".repeat(129),
  ])("%j is not the name of a room", (room) => {
    expect(isRoom(room)).toBe(false)
  })
})

// The browser drops the reason of a close that comes back without the protocol that it offered.
describe("an app that speaks another version", () => {
  test.each(["realtime.v0", "realtime.v2", "realtime.v9999"])(
    "with %s is told to update, in its own protocol",
    async (protocol) => {
      mockApi()
      const name = wiki()
      const token = await ticket(name, "user:ana")
      expect(await knock(name, `${protocol}, ${token}`)).toEqual({
        ...{ protocol, code: 4426, reason: `this is ${SUBPROTOCOL}` },
      })
      expect(await refusal(name, token)).toBeNull()
    },
  )

  test.each(["realtime.v", "realtime.v12345", "xrealtime.v1", "relay.v1"])(
    "%s is not a version of the relay, and does not come back in the header",
    async (protocol) => {
      const name = wiki()
      const token = await ticket(name, "user:ana")
      expect(await knock(name, `${protocol}, ${token}`)).toEqual({
        ...{ protocol: SUBPROTOCOL, code: 4401, reason: "ticket" },
      })
    },
  )
})
