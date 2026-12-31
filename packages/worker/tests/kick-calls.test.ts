import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import {
  Close,
  KICK_HOLD_MS,
  MAX_KICK_ROOMS,
  MAX_TICKET_MS,
  parseKick,
} from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  callRelay,
  type FakeApi,
  inside,
  mockApi,
  Peer,
  refusal,
  room,
  sayAs,
  stubOf,
  ticket,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.useRealTimers()
})

const REVOKED = { code: Close.kicked, reason: "revoked" }
const now = () => Date.now()

async function kick(who: string[], rooms: string[], at = now()) {
  const res = await callRelay("kick", { who, rooms, at })
  return { status: res.status, ...((await res.json()) as object) }
}

const kicksOf = (name: string) =>
  inside(name, (sql) => {
    const rows = sql.exec<{ who: string; at: number }>("SELECT * FROM kicks")
    return Object.fromEntries(rows.toArray().map((r) => [r.who, r.at]))
  })

const count = (name: string, table: string) =>
  inside(name, (sql) => sql.exec(`SELECT 1 FROM ${table}`).toArray().length)

describe("a malformed kick request", () => {
  const ids = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => `${prefix}${i}`)

  const all = (name: string) => ({ who: ["*"], rooms: [name], at: now() })
  const wrong: [string, (name: string) => object][] = [
    ["empty", () => ({})],
    ["without a time", (n) => ({ ...all(n), at: undefined })],
    [
      "with the time in seconds",
      (n) => ({ ...all(n), at: Math.floor(now() / 1000) }),
    ],
    ["with the time in the future", (n) => ({ ...all(n), at: now() + 61_000 })],
    ["with a broken time", (n) => ({ ...all(n), at: now() + 0.5 })],
    ["with the time as text", (n) => ({ ...all(n), at: String(now()) })],
    ["with a null time", (n) => ({ ...all(n), at: null })],
    ["without who", (n) => ({ ...all(n), who: undefined })],
    ["with an empty who", (n) => ({ ...all(n), who: [] })],
    ["with who as text", (n) => ({ ...all(n), who: "*" })],
    [
      "with 101 people",
      (n) => ({ ...all(n), who: [...ids(100, "user:p"), "*"] }),
    ],
    ["without rooms", (n) => ({ ...all(n), rooms: undefined })],
    ["with empty rooms", (n) => ({ ...all(n), rooms: [] })],
    ["with the room as text", (n) => ({ ...all(n), rooms: n })],
    [
      "with 1001 rooms",
      (n) => ({ ...all(n), rooms: [n, ...ids(1_000, "test:r")] }),
    ],
  ]
  const nobody = [
    "ana",
    "user:",
    "user:*",
    "user:a b",
    "user:ana ",
    "session:",
    "sessions:s1",
    "**",
    "",
    7,
    null,
    ["*"],
  ]
  for (const bad of nobody)
    wrong.push([
      `with ${JSON.stringify(bad)} in who`,
      (n) => ({ ...all(n), who: ["*", bad] }),
    ])
  const nowhere = [
    "wiki/acme",
    "wiki acme",
    "wiki:acme ",
    ":acme",
    "wiki:café",
    "x".repeat(129),
    "*",
    "",
    7,
    null,
  ]
  for (const bad of nowhere)
    wrong.push([
      `with ${JSON.stringify(bad)} in rooms`,
      (n) => ({ ...all(n), rooms: [n, bad] }),
    ])

  test("answers 400, closes nobody and is not remembered", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const early = await ticket(name, "user:bruno")
    // With the clock running, a time in the future becomes valid on its way to the relay.
    vi.useFakeTimers({ toFake: ["Date"], now: now() })
    for (const [label, make] of wrong) {
      const res = await callRelay("kick", make(name))
      expect([res.status, await res.json()], label).toEqual([
        400,
        { code: "bad_request" },
      ])
    }
    expect(await kicksOf(name)).toEqual({})
    expect(ana.closed).toBeNull()
    expect(await refusal(name, early)).toBeNull()
  })

  test("with 100 people, 1000 rooms or 50 s ahead of our clock, is valid", async () => {
    const name = room()
    const last = await Peer.open(name, "user:p99")
    expect(await kick(ids(100, "user:p"), [name])).toEqual({
      status: 200,
      rooms: 1,
      closed: 1,
    })
    expect(await last.out()).toEqual(REVOKED)
    const ahead = await Peer.open(name, "user:ana")
    expect(await kick(["user:ana"], [name], now() + 50_000)).toEqual({
      status: 200,
      rooms: 1,
      closed: 1,
    })
    expect(await ahead.out()).toEqual(REVOKED)
    expect(
      parseKick({ ...all(name), rooms: ids(MAX_KICK_ROOMS, "test:r") }),
    ).not.toBeNull()
  })
})

interface Fetching {
  fetch: (request: Request) => Promise<Response>
}

/** Answers in place of the room, only to the kick, until the cure. */
async function intercept(
  name: string,
  answer: (real: () => Promise<Response>) => Promise<Response>,
) {
  await runInDurableObject(stubOf(name), (o: DurableObject) => {
    const target = o as unknown as Fetching
    const real = target.fetch.bind(o)
    target.fetch = (r) =>
      r.url.endsWith("/kick") ? answer(() => real(r)) : real(r)
  })
  return () =>
    runInDurableObject(stubOf(name), (o: DurableObject) => {
      delete (o as unknown as Partial<Fetching>).fetch
    })
}

describe("the kick from several rooms", () => {
  test("closes the person in all of them, and adds up those that answer together", async () => {
    const rooms = [room(), room(), room()]
    const peers = await Promise.all(
      rooms.map((name) => Peer.open(name, "user:ana")),
    )
    const late = async (real: () => Promise<Response>) => {
      const text = await (await real()).text()
      const body = new ReadableStream<Uint8Array>({
        async start(c) {
          await wait(150)
          c.enqueue(new TextEncoder().encode(text))
          c.close()
        },
      })
      return new Response(body)
    }
    for (const name of rooms) await intercept(name, late)
    expect(await kick(["user:ana"], rooms)).toEqual({
      status: 200,
      rooms: 3,
      closed: 3,
    })
    expect(await Promise.all(peers.map((p) => p.out()))).toEqual(
      Array(3).fill(REVOKED),
    )
  })

  const FAILURES: [string, () => Promise<Response>][] = [
    ["answers 500", async () => new Response("", { status: 500 })],
    // `vitest.config.ts` only forgives a stray error that says "debug abort".
    ["throws an error", async () => Promise.reject(new Error("debug abort"))],
  ]

  test.each(FAILURES)(
    "when one %s, the others kick, and repeating finishes the job",
    async (_, fail) => {
      const [one, sick, other] = [room(), room(), room()]
      const rooms = [one, sick, other]
      const [a, b, c] = [
        await Peer.open(one, "user:ana"),
        await Peer.open(sick, "user:ana"),
        await Peer.open(other, "user:ana"),
      ]
      const heal = await intercept(sick, fail)
      const at = now()
      expect(await kick(["user:ana"], rooms, at)).toEqual({
        status: 502,
        code: "incomplete",
        failed: [sick],
      })
      expect([await a.out(), b.closed, await c.out()]).toEqual([
        REVOKED,
        null,
        REVOKED,
      ])
      const back = await Peer.open(one, "user:ana", { iat: at + 1 })
      await heal()
      const again = await kick(["user:ana"], rooms, at)
      expect(again).toMatchObject({ status: 200, rooms: 3 })
      expect([await b.out(), back.closed]).toEqual([REVOKED, null])
    },
  )

  test("a sick one does not stop those that come after the first 50", async () => {
    const rooms = Array.from({ length: 60 }, room)
    const [sick = "", last = ""] = [rooms[0], rooms[59]]
    const ana = await Peer.open(last, "user:ana")
    const heal = await intercept(
      sick,
      async () => new Response("", { status: 500 }),
    )
    const at = now()
    expect(await kick(["user:ana"], rooms, at)).toEqual({
      status: 502,
      code: "incomplete",
      failed: [sick],
    })
    expect(await ana.out()).toEqual(REVOKED)
    await heal()
    expect(await kick(["user:ana"], rooms, at)).toEqual({
      status: 200,
      rooms: 60,
      closed: 0,
    })
    expect(await Promise.all(rooms.map(kicksOf))).toEqual(
      Array(60).fill({ "user:ana": at }),
    )
  })
})

async function say(name: string, text: string, extra: object = {}) {
  const res = await sayAs(name, text, extra)
  return { status: res.status, ...((await res.json()) as object) }
}

describe("what an agent read before the kick", () => {
  const NAMES = [
    ["of the person", "user:ana"],
    ["of the agent", "agent:writer"],
    ["of everyone", "*"],
  ] as const

  test.each(NAMES)(
    "%s is refused with 403 and writes nothing, in a room that nobody opened",
    async (_, who) => {
      const name = room()
      const iat = now()
      await kick([who], [name], iat)
      expect(await say(name, "late", { iat })).toEqual({
        status: 403,
        code: "revoked",
      })
      expect([
        await count(name, "log"),
        await count(name, "messages"),
        api.log(name),
      ]).toEqual([0, 0, []])
    },
  )

  test.each(NAMES)(
    "%s is refused in an open room, and what it read later passes",
    async (_, who) => {
      const name = room()
      const at = now()
      const bruno = await Peer.open(name, "user:bruno", { iat: at + 1 })
      await kick([who], [name], at)
      expect(await say(name, "late", { iat: at - 1 })).toEqual({
        status: 403,
        code: "revoked",
      })
      expect(await say(name, "new", { iat: at + 1 })).toEqual({
        status: 200,
        seq: 1,
      })
      await bruno.heard("new")
      expect([bruno.texts, await count(name, "log")]).toEqual([["new"], 1])
    },
  )

  test("longer ago than a ticket lasts is refused, because the room may have forgotten the kick", async () => {
    const name = room()
    const at = now() - KICK_HOLD_MS - 1_000
    await say(name, "first")
    await kick(["user:ana"], [name], at)
    await runDurableObjectAlarm(stubOf(name))
    expect(await count(name, "kicks")).toBe(0)
    expect(await say(name, "late", { iat: at - 1_000 })).toEqual({
      status: 403,
      code: "expired",
    })
    const iat = now() - MAX_TICKET_MS + 5_000
    expect(await say(name, "and second", { iat })).toEqual({
      status: 200,
      seq: 2,
    })
    await until(() => api.texts(name).length === 2, "delivered")
    expect(api.texts(name)).toEqual(["first", "and second"])
  })

  test("is not refused because of the kick of another person or another agent", async () => {
    const name = room()
    const iat = now()
    await kick(["user:bruno", "agent:reviewer", "session:ana"], [name])
    expect(await say(name, "text", { iat })).toEqual({ status: 200, seq: 1 })
  })
})
