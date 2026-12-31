import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { Close, SUBPROTOCOL } from "@netunolabs/relay-contract"
import { verifyTicket } from "@netunolabs/relay-contract/ticket"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  abort,
  CHAT,
  dial,
  env,
  type FakeApi,
  info,
  inside,
  mockApi,
  refusal,
  room,
  stubOf,
  textPartsOf,
  ticket,
  tweak,
  until,
  worker,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const HOST = "https://relay.test"
const REFUSED = { code: Close.bad_ticket, reason: "ticket" }
const EXPIRED = { code: Close.bad_ticket, reason: "expired" }
const USED = { code: Close.bad_ticket, reason: "ticket already used" }
const UNTOUCHED = { born: false, sockets: 0, log: 0, used: 0 }

const sockets = (name: string) =>
  inside(name, (_, state) => state.getWebSockets().length)

const trace = (name: string) =>
  inside(name, (sql, state) => {
    const tables = "SELECT 1 FROM sqlite_master WHERE name = 'log'"
    const born = sql.exec(tables).toArray().length > 0
    const count = (table: string) =>
      born ? sql.exec(`SELECT 1 FROM ${table}`).toArray().length : 0
    const { length } = state.getWebSockets()
    return { born, sockets: length, log: count("log"), used: count("used") }
  })

const upgrade = (offer: string, extra: Record<string, string> = {}) => ({
  upgrade: "websocket",
  origin: "https://app.test",
  ...(offer ? { "sec-websocket-protocol": offer } : {}),
  ...extra,
})

async function answer({ webSocket: ws }: Response) {
  if (!ws) throw new Error("no socket")
  const { promise, resolve } = Promise.withResolvers<object | null>()
  ws.addEventListener("message", () => resolve(null))
  ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason }))
  ws.accept()
  return promise
}

describe("the handshake", () => {
  test("without a ticket, or with it out of the second place, is refused", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const url = `${HOST}/rooms/${name}`
    const wrong: [string, object][] = [
      [url, upgrade("")],
      [url, upgrade(SUBPROTOCOL)],
      [url, upgrade(`${SUBPROTOCOL}, `)],
      [url, upgrade(token)],
      [url, upgrade(`${token}, ${SUBPROTOCOL}`)],
      [url, upgrade(`other.v9, ${token}`)],
      [url, upgrade("", { authorization: `Bearer ${token}` })],
      [`${url}?ticket=${token}`, upgrade("")],
    ]
    for (const [at, headers] of wrong)
      expect(
        await answer(await worker.fetch(at, { headers } as RequestInit)),
      ).toEqual(REFUSED)
    expect(await trace(name)).toEqual(UNTOUCHED)
    expect(await refusal(name, token)).toBeNull()
  })

  test("from another origin is refused with 4405, and does not spend the ticket", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    for (const origin of [
      "https://evil.test",
      "https://app.test.evil.test",
      "http://app.test",
      "https://sub.app.test",
      "null",
    ])
      expect(await refusal(name, token, origin), origin).toEqual({
        code: Close.forbidden,
        reason: "origin",
      })
    expect(await trace(name)).toEqual(UNTOUCHED)
    expect(await refusal(name, token)).toBeNull()
  })

  test("from something that is not a browser, without an origin, enters", async () => {
    const name = room()
    expect(await refusal(name, await ticket(name, "user:ana"), null)).toBeNull()
  })

  test("brings to the room what came in the query of the URL", async () => {
    const name = room()
    const asked: string[] = []
    await tweak(name, {
      opened: (_: WebSocket, __: object, { url }: Request) =>
        void asked.push(new URL(url).search),
    })
    const token = await ticket(name, "user:ana")
    const url = `${HOST}/rooms/${encodeURIComponent(name)}?after=7&x=a%20b`
    const headers = upgrade(`${SUBPROTOCOL}, ${token}`)
    expect(await answer(await worker.fetch(url, { headers }))).toBeNull()
    expect(asked).toEqual(["?after=7&x=a%20b"])
  })

  test("without asking for the upgrade answers 426, and does not spend the ticket", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const headers = { "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}` }
    const res = await worker.fetch(`${HOST}/rooms/${name}`, { headers })
    expect([res.status, await res.text()]).toEqual([426, "websocket only"])
    expect(await trace(name)).toEqual(UNTOUCHED)
    expect(await refusal(name, token)).toBeNull()
  })

  // Without the subprotocol back, the browser closes with 1006 and does not show the code.
  test("returns the subprotocol, accepted or refused", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const headers = upgrade(`${SUBPROTOCOL}, ${token}`)
    for (const at of [room(), name]) {
      const res = await worker.fetch(`${HOST}/rooms/${at}`, { headers })
      expect(res.headers.get("sec-websocket-protocol")).toBe(SUBPROTOCOL)
      expect(await answer(res)).toEqual(at === name ? null : REFUSED)
    }
  })
})

describe("a room that cannot open", () => {
  test("because it threw an error closes with 4503, and does not spend the ticket", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const fetch = async () => Promise.reject(new Error("debug abort"))
    await tweak(name, { fetch })
    const reason = "room unavailable"
    expect(await refusal(name, token)).toEqual({
      code: Close.unavailable,
      reason,
    })
    expect(await trace(name)).toEqual(UNTOUCHED)
    await evictDurableObject(stubOf(name))
    expect(await refusal(name, token)).toBeNull()
  })
})

describe("the clock of the room", () => {
  const START = Math.ceil(Date.now() / 1_000) * 1_000
  const clock = (ms: number) => vi.setSystemTime(START + ms)
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }))
  afterEach(() => void vi.useRealTimers())

  // `jose` rounds the time down: up to 1 s after it expires, only the room notices.
  test("refuses a ticket that expired a fraction of a second ago", async () => {
    const name = room()
    const { TICKET_PUBLIC_KEYS: keys, PUBLIC_URL: audience } = env
    const token = await ticket(name, "user:ana", { exp: START + 10 })
    clock(999)
    expect(await verifyTicket(token, keys, audience)).not.toBeNull()
    expect(await refusal(name, token)).toEqual(EXPIRED)
    expect(await trace(name)).toEqual({ ...UNTOUCHED, born: true })
    clock(1_010)
    expect(await refusal(name, token)).toEqual(REFUSED)
  })
})

// 64 bytes do not fill the last character: the 4 spare bits change the text, and not the signature.
function twinOf(token: string): string {
  const letters =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
  return token.slice(0, -1) + letters[letters.indexOf(token.slice(-1)) ^ 1]
}

describe("a ticket used again", () => {
  test("is refused, with the first connection open or already closed", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const ws = await dial(name, token)
    ws.accept()
    expect(await refusal(name, token)).toEqual(USED)
    expect(await sockets(name)).toBe(1)
    ws.close(1000)
    await until(async () => (await sockets(name)) === 0, "closed")
    expect(await refusal(name, token)).toEqual(USED)
    expect(await sockets(name)).toBe(0)
    expect(await refusal(name, await ticket(name, "user:ana"))).toBeNull()
  })

  test("by five handshakes together lets only one in", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const all = await Promise.all(
      Array.from({ length: 5 }, () => refusal(name, token)),
    )
    expect(all.filter((a) => a === null)).toHaveLength(1)
    expect(all.filter((a) => a !== null)).toEqual(Array(4).fill(USED))
    expect(await sockets(name)).toBe(1)
  })

  test("with the last character of the signature changed is refused, because the jti is the same", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const twin = twinOf(token)
    expect(twin).not.toBe(token)
    const [one, other] = await Promise.all(
      [token, twin].map((t) =>
        verifyTicket(t, env.TICKET_PUBLIC_KEYS, env.PUBLIC_URL),
      ),
    )
    expect(one?.jti).toBeTruthy()
    expect(other).toEqual(one)
    expect(await refusal(name, token)).toBeNull()
    expect(await refusal(name, twin)).toEqual(USED)
    expect(await sockets(name)).toBe(1)
  })

  test("is refused after the room crashes, and after its sweep", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    expect(await refusal(name, token)).toBeNull()
    await abort(name)
    expect(await refusal(name, token)).toEqual(USED)
    await runDurableObjectAlarm(stubOf(name))
    expect(await refusal(name, token)).toEqual(USED)
    expect(await refusal(name, await ticket(name, "user:ana"))).toBeNull()
  })

  test("does not let the room go cold while it is still valid", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const ws = await dial(name, token, undefined, `?conversation=${CHAT}`)
    ws.accept()
    await until(async () => (await info(name)).members === 1, "open")
    const parts = textPartsOf("hi")
    ws.send(JSON.stringify({ t: "post", conversation: CHAT, id: "1", parts }))
    await until(() => api.log(name).length, "delivered")
    ws.close(1000)
    await until(async () => (await sockets(name)) === 0, "empty")
    const cool = async (held: boolean) => {
      await inside(name, (sql) => {
        const idle = "INSERT OR REPLACE INTO meta (k, v) VALUES ('idle', ?)"
        sql.exec(idle, Date.now() - 30 * 86_400_000)
        if (!held) sql.exec("UPDATE used SET until = 0")
      })
      await runDurableObjectAlarm(stubOf(name))
      return !(await trace(name)).born
    }
    expect(await cool(true)).toBe(false)
    expect(await refusal(name, token)).toEqual(USED)
    expect(await cool(false)).toBe(true)
  })
})
