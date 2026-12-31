import { listDurableObjectIds } from "cloudflare:test"
import { Close, isRoom, SUBPROTOCOL } from "@netunolabs/relay-contract"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { signTicket } from "@netunolabs/relay-contract/ticket"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Env } from "../src/env.ts"
import entry from "../src/index.ts"
import {
  CHAT_BLOCK,
  env,
  mockApi,
  Peer,
  room,
  sayAs,
  testRoom,
  ticket,
  until,
  wiki,
} from "./harness.ts"

let errors: string[]

beforeEach(() => {
  mockApi()
  errors = []
  vi.spyOn(console, "error").mockImplementation((line) => {
    errors.push(String(line))
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** The relay with another configuration, in a new instance. */
const relayWith = (change: Partial<Env>, host = "https://relay.test") =>
  relayAt({ ...env, ...change }, host)

/** The relay with these bindings, for whoever knocks at this URL. */
function relayAt(bindings: Env, host: string) {
  const ask = (path: string, init: RequestInit = {}) =>
    entry.fetch(new Request(host + path, init) as never, bindings)

  async function knock(name: string, token: string, origin?: string) {
    const headers = {
      upgrade: "websocket",
      "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
      ...(origin ? { origin } : {}),
    }
    const res = await ask(`/rooms/${encodeURIComponent(name)}`, { headers })
    const { promise, resolve } = Promise.withResolvers<object | null>()
    const ws = res.webSocket as unknown as WebSocket
    ws.addEventListener("message", () => resolve(null))
    ws.addEventListener("close", ({ code, reason }) =>
      resolve({ code, reason }),
    )
    ws.accept()
    return promise
  }

  async function call(path: string, payload: object) {
    const body = JSON.stringify(payload)
    const url = `${host}/internal/${path}`
    const signed = await signedHeaders(env.INTERNAL_SECRET, "POST", url, body)
    const init = { method: "POST", headers: signed, body }
    const res = await ask(`/internal/${path}`, init)
    return { status: res.status, body: await res.json() }
  }
  const health = async () => (await ask("/healthz")).json()
  return { ask, knock, call, health }
}

const misconfigured = (name: string) => ({
  ...{ status: 500, body: { code: "misconfigured", name } },
})
const closed = (reason: string) => ({ code: Close.misconfigured, reason })
const told = () => errors.map((line) => JSON.parse(line))
const born = async () => (await listDurableObjectIds(env.ROOM)).length
const kickOf = (...rooms: string[]) => ({
  ...{ who: ["user:ana"], rooms, at: Date.now() },
})

describe("a configuration error that applies to everything", () => {
  const wrong: [string, Partial<Env>][] = [
    ["PUBLIC_URL", { PUBLIC_URL: "relay.test" }],
    ["TICKET_PUBLIC_KEYS", { TICKET_PUBLIC_KEYS: "{" }],
    ["UPSTREAM", { UPSTREAM: "database" }],
    ["LOCATION_HINT", { LOCATION_HINT: "brazil" }],
    ["JURISDICTION", { JURISDICTION: "br" }],
  ]

  test.each(wrong)(
    "%s closes with 4500 before the ticket, and the calls say the same",
    async (name, change) => {
      const before = await born()
      const { knock, call, health } = relayWith(change)
      for (const at of [testRoom(), wiki()]) {
        expect(await knock(at, "not even a ticket")).toEqual(closed(name))
        expect(await call(`rooms/${at}/info`, {})).toEqual(misconfigured(name))
      }
      expect(await health()).toMatchObject({ ok: true, flaw: name })
      expect(await born()).toBe(before)
    },
  )

  test.each(wrong.filter(([name]) => name !== "JURISDICTION"))(
    "with an invalid %s, whoever is already inside can still be kicked",
    async (_, change) => {
      const name = room()
      const ana = await Peer.open(name, "user:ana")
      expect(await relayWith(change).call("kick", kickOf(name))).toEqual({
        ...{ status: 200, body: { rooms: 1, closed: 1 } },
      })
      expect(await ana.out()).toMatchObject({ code: Close.kicked })
    },
  )

  test("with an invalid JURISDICTION the kick is refused: it would go to empty rooms and say it worked", async () => {
    const before = await born()
    const { call } = relayWith({ JURISDICTION: "br", PUBLIC_URL: "//" })
    const asked = await call("kick", kickOf(room()))
    expect(asked).toEqual(misconfigured("JURISDICTION"))
    expect(await born()).toBe(before)
  })

  test("a caller that does not sign is not told what is missing", async () => {
    const { ask } = relayWith({ UPSTREAM: "database" })
    const init = { method: "POST", body: "{}" }
    expect((await ask("/internal/kick", init)).status).toBe(401)
  })

  test("goes to the log once per instance and per variable", async () => {
    const one = relayWith({ PUBLIC_URL: "//", INTERNAL_SECRET: "" })
    for (let i = 0; i < 3; i++) await one.knock(room(), "x")
    await one.call("kick", kickOf(room()))
    const line = { ev: "misconfigured", version: env.VERSION }
    expect(told()).toMatchObject([{ ...line, name: "PUBLIC_URL" }])
    await relayWith({ PUBLIC_URL: "//" }).knock(room(), "x")
    expect(told()).toHaveLength(2)
  })
})

describe("something missing that only real rooms need", () => {
  const waiting = { CALLBACK_URL: "", CALLBACK_SECRET: "" }

  test("shows up after a good ticket, and never before", async () => {
    const { knock, health } = relayWith(waiting)
    const name = wiki()
    const other = await ticket(wiki(), "user:ana")
    for (const bad of ["x", other])
      expect(await knock(name, bad)).toEqual({
        ...{ code: Close.bad_ticket, reason: "ticket" },
      })
    expect(told()).toEqual([])
    const good = await ticket(name, "user:ana")
    expect(await knock(name, good)).toEqual(closed("CALLBACK_URL"))
    expect(told()).toMatchObject([{ name: "CALLBACK_URL", room: name }])
    expect(await health()).toMatchObject({ mode: "api", flaw: "CALLBACK_URL" })
  })

  test("does not stop the test rooms: they keep what is written, without an API or a secret", async () => {
    const { knock, call } = relayWith(waiting)
    const name = testRoom()
    expect(await knock(name, await ticket(name, "user:ana"))).toBeNull()
    expect((await call(`rooms/${name}/info`, {})).status).toBe(200)
    expect((await sayAs(name, "hi", { id: "m1" })).status).toBe(200)
    const kept = async () => {
      const block = { block: CHAT_BLOCK }
      const { body } = await call(`rooms/${name}/archive`, block)
      return body as { last: number }
    }
    await until(async () => (await kept()).last === 1, "kept")
    expect(told()).toEqual([])
  })

  test("answers the calls of the rooms, but the kick passes", async () => {
    const { call } = relayWith(waiting)
    const name = wiki()
    const ana = await Peer.open(name, "user:ana")
    const asked = await call(`rooms/${name}/event`, { event: "hi" })
    expect(asked).toEqual(misconfigured("CALLBACK_URL"))
    expect(await call("kick", kickOf(name))).toEqual({
      ...{ status: 200, body: { rooms: 1, closed: 1 } },
    })
    expect(await ana.out()).toMatchObject({ code: Close.kicked })
  })
})

test("without the secret, only the calls are refused", async () => {
  const { knock, call, health } = relayWith({ INTERNAL_SECRET: undefined })
  const name = room()
  expect(await call(`rooms/${name}/info`, {})).toEqual(
    misconfigured("INTERNAL_SECRET"),
  )
  expect(await knock(name, await ticket(name, "user:ana"))).toBeNull()
  expect(await health()).toMatchObject({ flaw: null })
})

describe("with the test rooms off", () => {
  const { knock, call } = relayWith({ TEST_ROOMS: "0" })

  test("they close with the reason, and their calls answer disabled", async () => {
    const before = await born()
    const name = testRoom()
    expect(await knock(name, await ticket(name, "user:ana"))).toEqual({
      ...{ code: Close.forbidden, reason: "test rooms are off" },
    })
    expect(await call(`rooms/${name}/info`, {})).toEqual({
      ...{ status: 409, body: { code: "disabled" } },
    })
    expect(await born()).toBe(before)
  })

  test("real rooms stay open", async () => {
    for (const name of [wiki(), "tests:1", "test"]) {
      expect(await knock(name, await ticket(name, "user:ana"))).toBeNull()
      expect((await call(`rooms/${name}/info`, {})).status).toBe(200)
    }
  })
})

describe("the keys it accepts", () => {
  const ONLY = {
    status: 200,
    body: { keys: ["k1"], url: "https://relay.test" },
  }

  test("says only their names, to a caller that signs", async () => {
    const { ask, call } = relayWith({})
    const asked = await call("keys", {})
    expect(asked).toEqual(ONLY)
    const [{ x }] = JSON.parse(`${env.TICKET_PUBLIC_KEYS}`).keys
    expect(JSON.stringify(asked)).not.toContain(x)
    const init = { method: "POST", body: "{}" }
    const refused = await ask("/internal/keys", init)
    expect(refused.status).toBe(401)
    expect(await refused.text()).not.toContain("k1")
  })

  test.each<[string, Partial<Env>]>([
    ["the test rooms closed", { TEST_ROOMS: "0" }],
    ["an invalid UPSTREAM", { UPSTREAM: "database" }],
    ["an invalid JURISDICTION", { JURISDICTION: "br" }],
    ["a missing secret that real rooms need", { CALLBACK_URL: "" }],
  ])("also with %s", async (_, change) => {
    expect(await relayWith(change).call("keys", {})).toEqual(ONLY)
  })

  test("counts only the valid ones, and says if it has no URL", async () => {
    const [good] = JSON.parse(`${env.TICKET_PUBLIC_KEYS}`).keys
    const keys = [good, { ...good, kid: "k2", x: "short" }]
    const TICKET_PUBLIC_KEYS = JSON.stringify({ keys })
    const relay = relayWith({ TICKET_PUBLIC_KEYS, PUBLIC_URL: undefined })
    expect(await relay.call("keys", {})).toEqual({
      ...{ status: 200, body: { keys: ["k1"], url: null } },
    })
  })

  test("without the secret, does not answer", async () => {
    const relay = relayWith({ INTERNAL_SECRET: "" })
    expect(await relay.call("keys", {})).toEqual(
      misconfigured("INTERNAL_SECRET"),
    )
  })
})

describe("the index of who is in which rooms", () => {
  const everywhere = () => ({ who: ["user:ana"], at: Date.now() })
  const DISABLED = { status: 409, body: { code: "disabled" } }

  /** An index that notes each use, and lets everyone through. */
  function recorder() {
    const asked: string[] = []
    const enter = async (at: string) => {
      asked.push(at)
      return true
    }
    const getByName = (name: string) => ({ enter: () => enter(name) })
    const PEOPLE = { getByName } as unknown as NonNullable<Env["PEOPLE"]>
    return { asked, PEOPLE }
  }

  /** Enters, and speaks through the API, on behalf of a person and of an agent. */
  async function use({ knock, call }: ReturnType<typeof relayWith>) {
    const name = wiki()
    expect(await knock(name, await ticket(name, "user:ana"))).toBeNull()
    expect(await knock(name, await ticket(name, "agent:writer"))).toBeNull()
    const agent = {
      ...{ actor: "agent:writer", by: "user:ana", name: "Writer" },
      ...{ iat: Date.now(), ttlMs: 30_000 },
    }
    const shown = await call(`rooms/${name}/presence`, agent)
    expect(shown.status).toBe(200)
  }

  test("in api mode it is off by default: the door makes no extra request, and a kick without rooms is disabled", async () => {
    const { asked, PEOPLE } = recorder()
    const relay = relayWith({ PEOPLE })
    await use(relay)
    expect(asked).toEqual([])
    expect(await relay.call("kick", everywhere())).toEqual(DISABLED)
  })

  test("when on, each entry goes through one object per name", async () => {
    const { asked, PEOPLE } = recorder()
    await use(relayWith({ PEOPLE, KICK_INDEX: "1" }))
    const both = ["agent:writer", "user:ana"]
    expect(asked).toEqual(["user:ana", ...both, ...both])
  })

  test("without the binding, it counts as off", async () => {
    const relay = relayWith({ PEOPLE: undefined, KICK_INDEX: "1" })
    await use(relay)
    expect(await relay.call("kick", everywhere())).toEqual(DISABLED)
  })
})

test("without the rate limit binding, the door stays open", async () => {
  const { knock } = relayWith({ ADMISSIONS: undefined })
  const name = room()
  expect(await knock(name, await ticket(name, "user:ana"))).toBeNull()
})

const ticketFor = (name: string, audience: string) => {
  const iat = Date.now()
  const claims = {
    ...{ jti: crypto.randomUUID(), sub: "user:ana", sid: "s1", name: "Ana" },
    ...{ room: name, level: "write" as const, iat, exp: iat + 60_000 },
  }
  return signTicket(claims, JSON.parse(env.TEST_PRIVATE_KEY), audience)
}

describe("without PUBLIC_URL, with two domains on the same Worker", () => {
  const [A, B] = ["https://relay.acme.test", "https://relay.other.test"]
  const REFUSED = { code: Close.bad_ticket, reason: "ticket" }
  /** The same instance, with the same bindings, serving both. */
  const both = () => {
    const { PUBLIC_URL: _, ...bindings } = env as Env
    return [relayAt(bindings, A), relayAt(bindings, B)] as const
  }

  test("the ticket of one is not valid on the other, and the attempt does not spend it", async () => {
    const [a, b] = both()
    const name = room()
    const [forA, forB] = [await ticketFor(name, A), await ticketFor(name, B)]
    expect(await b.knock(name, forA)).toEqual(REFUSED)
    expect(await a.knock(name, forB)).toEqual(REFUSED)
    expect(await a.knock(name, forA)).toBeNull()
    expect(await b.knock(name, forB)).toBeNull()
    expect(await a.health()).toMatchObject({ flaw: null })
  })

  test("nor is one for a similar host, for another port or for http", async () => {
    const [a] = both()
    const name = room()
    for (const audience of [
      ...["https://acme.test", "https://relay.acme.test.mal.test"],
      ...["https://relay.acme.test.", "https://relay.acme.test:8443"],
      ...["http://relay.acme.test", "relay.acme.test", "", "*"],
    ])
      expect(
        await a.knock(name, await ticketFor(name, audience)),
        audience,
      ).toEqual(REFUSED)
  })

  test("a header that names another host does not change who the ticket is for", async () => {
    const [, b] = both()
    const name = room()
    const token = await ticketFor(name, A)
    const res = await b.ask(`/rooms/${name}`, {
      headers: {
        ...{ upgrade: "websocket", host: new URL(A).host },
        ...{ "x-forwarded-host": new URL(A).host, "x-forwarded-proto": "http" },
        "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
      },
    })
    const ws = res.webSocket as unknown as WebSocket
    const { promise, resolve } = Promise.withResolvers<object>()
    ws.addEventListener("close", ({ code, reason }) =>
      resolve({ code, reason }),
    )
    ws.accept()
    expect(await promise).toEqual(REFUSED)
  })

  test("used on one, the ticket is spent in the room, which is the same on both", async () => {
    const [a, b] = both()
    const name = room()
    const token = await ticketFor(name, A)
    expect(await a.knock(name, token)).toBeNull()
    expect(await a.knock(name, token)).toMatchObject({
      reason: "ticket already used",
    })
    const ana = await b.call(`rooms/${name}/info`, {})
    expect(ana.status).toBe(200)
  })

  // The URL is not part of the signature: what separates two relays is the secret of each one.
  test("a signed call works through either of them, and not with the secret of another relay", async () => {
    const [a] = both()
    const name = room()
    const body = "{}"
    const path = `/internal/rooms/${name}/info`
    const signed = (secret: string) =>
      signedHeaders(secret, "POST", B + path, body)
    const ask = async (secret: string) =>
      (
        await a.ask(path, {
          method: "POST",
          headers: await signed(secret),
          body,
        })
      ).status
    expect(await ask(env.INTERNAL_SECRET)).toBe(200)
    expect(
      await ask("the secret of another relay, more than long enough"),
    ).toBe(401)
  })

  test("the browser's origin is still checked, and http is refused", async () => {
    const [a] = both()
    const name = room()
    const token = await ticketFor(name, A)
    for (const origin of [A, "https://mal.test", "http://localhost:5173"])
      expect(await a.knock(name, token, origin), origin).toEqual({
        ...{ code: Close.forbidden, reason: "origin" },
      })
    expect(await a.knock(name, token, "https://app.test")).toBeNull()
    const plain = relayWith({ PUBLIC_URL: undefined }, "http://relay.acme.test")
    for (const path of ["/healthz", `/rooms/${name}`, "/internal/kick"])
      expect((await plain.ask(path)).status, path).toBe(403)
  })

  test("with PUBLIC_URL, only it is valid, wherever the request comes from", async () => {
    const name = room()
    const { knock } = relayWith({ PUBLIC_URL: A }, B)
    expect(await knock(name, await ticketFor(name, B))).toEqual(REFUSED)
    expect(await knock(name, await ticketFor(name, A))).toBeNull()
  })

  test("in `wrangler dev`, the loopback opens without encryption, with the three names", async () => {
    const { knock } = relayWith(
      { PUBLIC_URL: undefined, ALLOWED_ORIGINS: "" },
      "http://localhost:8787",
    )
    const name = room()
    const token = await ticketFor(name, "http://127.0.0.1:8787")
    expect(await knock(name, token, "http://localhost:5173")).toBeNull()
  })
})

describe("on a developer's computer", () => {
  const HERE = "http://127.0.0.1:8790"
  const { knock } = relayWith({ PUBLIC_URL: HERE, ALLOWED_ORIGINS: "" }, HERE)

  test.each(["127.0.0.1", "localhost", "[::1]"])(
    "a ticket made for %s enters, from any page here",
    async (host) => {
      const name = room()
      const token = await ticketFor(name, `http://${host}:8790`)
      expect(await knock(name, token, "http://localhost:5173")).toBeNull()
    },
  )

  test("another port, another host and another origin stay out", async () => {
    const name = room()
    for (const host of ["http://localhost:8791", "http://192.168.0.7:8790"])
      expect(await knock(name, await ticketFor(name, host))).toEqual({
        ...{ code: Close.bad_ticket, reason: "ticket" },
      })
    const token = await ticketFor(name, HERE)
    expect(await knock(name, token, "https://app.test")).toEqual({
      ...{ code: Close.forbidden, reason: "origin" },
    })
  })

  test("elsewhere, a ticket for the loopback is not valid", async () => {
    const name = room()
    const token = await ticketFor(name, "http://localhost:8790")
    expect(await relayWith({}).knock(name, token)).toEqual({
      ...{ code: Close.bad_ticket, reason: "ticket" },
    })
    expect(isRoom(name)).toBe(true)
  })
})
