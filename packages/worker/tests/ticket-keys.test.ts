import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test"
import { Close, SUBPROTOCOL } from "@netunolabs/relay-contract"
import { type TicketKey, verifyTicket } from "@netunolabs/relay-contract/ticket"
import { beforeEach, describe, expect, test } from "vitest"
import type { Env } from "../src/env.ts"
import handler from "../src/index.ts"
import { type Badge, Header } from "../src/room/door.ts"
import {
  type Closed,
  dial,
  env,
  inside,
  kick,
  mockApi,
  Peer,
  rawTicket,
  reconfigure,
  room,
  stubOf,
  ticket,
  until,
  wait,
  worker,
} from "./harness.ts"

beforeEach(() => {
  mockApi()
})

const REFUSED = { code: Close.bad_ticket, reason: "ticket" }
const REMOVED = { code: Close.bad_ticket, reason: "key removed" }
const READ_ONLY = { code: Close.forbidden, reason: "read only" }

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair
const jwk = async (key: CryptoKey) =>
  (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey
const nextPrivate = JSON.stringify(await jwk(pair.privateKey))

const [K1] = JSON.parse(env.TICKET_PUBLIC_KEYS).keys as [TicketKey]
const { kty, crv, x } = (await jwk(pair.publicKey)) as TicketKey
const K2: TicketKey = { kid: "k2", kty, crv, x }

const claims = (name: string, extra: object = {}) => {
  const iat = Date.now() / 1000
  const person = { sub: "user:ana", sid: "s1", name: "Ana" }
  const jti = crypto.randomUUID()
  return {
    jti,
    ...person,
    room: name,
    level: "write",
    iat,
    exp: iat + 60,
    ...extra,
  }
}
const byK1 = (name: string) => rawTicket(claims(name))
const byK2 = (name: string, kid = "k2") =>
  rawTicket(claims(name), { kid }, nextPrivate)

const published = (...keys: TicketKey[]) => JSON.stringify({ keys })

const verified = async (token: string, ...keys: TicketKey[]) =>
  verifyTicket(token, published(...keys), env.PUBLIC_URL)

async function answer({ webSocket: ws }: Response): Promise<Closed | null> {
  if (!ws) throw new Error("no socket")
  const { promise, resolve } = Promise.withResolvers<Closed | null>()
  ws.addEventListener("message", () => resolve(null))
  ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason }))
  ws.accept()
  return promise
}

/** The door as it is after a deploy with another configuration. */
async function knockWith(change: Partial<Env>, name: string, token: string) {
  await reconfigure(name, change)
  const headers = {
    upgrade: "websocket",
    "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
  }
  const url = `https://relay.test/rooms/${encodeURIComponent(name)}`
  const request = new Request(url, { headers })
  type Incoming = Parameters<typeof handler.fetch>[0]
  return answer(await handler.fetch(request as Incoming, { ...env, ...change }))
}

const badges = (name: string) =>
  inside(name, (_, state) =>
    state.getWebSockets().map((ws) => ws.deserializeAttachment() as Badge),
  )
const count = (name: string, table: string) =>
  inside(name, (sql) => sql.exec(`SELECT 1 FROM ${table}`).toArray().length)

describe("the key swap", () => {
  test("a ticket from k2 enters while k1 is still valid, and each one carries its own key", async () => {
    const name = room()
    const keys = { TICKET_PUBLIC_KEYS: published(K1, K2) }
    expect(await knockWith(keys, name, await byK2(name))).toBeNull()
    expect(await knockWith(keys, name, await byK1(name))).toBeNull()
    expect((await badges(name)).map((b) => b.kid).sort()).toEqual(["k1", "k2"])
  })

  test("once k1 leaves the list, only k2 is valid", async () => {
    const name = room()
    const keys = { TICKET_PUBLIC_KEYS: published(K2) }
    expect(await knockWith(keys, name, await byK1(name))).toEqual(REFUSED)
    expect(await knockWith(keys, name, await byK2(name))).toBeNull()
  })

  test("with both live, the kid must be that of the key that signed", async () => {
    const name = room()
    expect(await verified(await byK2(name, "k1"), K1, K2)).toBeNull()
    const nameless = await rawTicket(claims(name), { kid: undefined })
    expect(await verified(nameless, K1, K2)).toBeNull()
    expect(await verified(nameless, { ...K1, kid: undefined })).toBeNull()
  })

  test("the room refuses whoever an old Worker let through with a key already removed", async () => {
    const name = room()
    const knock = (kid: string) => {
      const now = Date.now()
      const admission = claims(name, { kid, iat: now, exp: now + 60_000 })
      const headers = {
        upgrade: "websocket",
        [Header.room]: name,
        [Header.claims]: encodeURIComponent(JSON.stringify(admission)),
      }
      return stubOf(name).fetch("https://room/connect", { headers })
    }
    const { status, headers, webSocket } = await knock("k-removed")
    expect([status, headers.get(Header.refused), webSocket]).toEqual([
      403,
      `${REMOVED.code} ${REMOVED.reason}`,
      null,
    ])
    expect((await knock("k1")).status).toBe(101)
    await reconfigure(name, { TICKET_PUBLIC_KEYS: "{" })
    expect((await knock("k1")).headers.get(Header.refused)).toBe(
      `${REMOVED.code} ${REMOVED.reason}`,
    )
  })

  test("a malformed key next to k1 takes nobody out", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const typo = published(K1, { ...K1, kid: "k2", x: "short" })
    await reconfigure(name, { TICKET_PUBLIC_KEYS: typo })
    await runInDurableObject(stubOf(name), (o: DurableObject) =>
      (o as unknown as { closeRemovedKeys(): void }).closeRemovedKeys(),
    )
    const bruno = await Peer.open(name, "user:bruno")
    await until(() => ana.people.size === 2, "ana sees bruno")
    expect([ana.closed, bruno.closed]).toEqual([null, null])
  })

  // The test environment does not swap keys midway: marking the connection with another one is the
  // same.
  test("takes out of the sleeping room whoever entered with the removed key, and only that person", async () => {
    const name = room()
    const intruder = await Peer.open(name, "user:intruder")
    const ana = await Peer.open(name, "user:ana")
    await inside(name, (_, state) => {
      for (const ws of state.getWebSockets("user:intruder"))
        ws.serializeAttachment({ ...ws.deserializeAttachment(), kid: "k0" })
    })
    await evictDurableObject(stubOf(name))
    expect(await runDurableObjectAlarm(stubOf(name))).toBe(true)
    expect(await intruder.out()).toEqual(REMOVED)
    await until(() => ana.people.size === 1, "ana sees it")
    expect(ana.closed).toBeNull()
  })
})

describe("a key with kinds", () => {
  test("opens the rooms of those kinds", async () => {
    const name = room()
    const keys = {
      TICKET_PUBLIC_KEYS: published({ ...K1, kinds: ["wiki", "chat"] }),
    }
    expect(await knockWith(keys, name, await byK1(name))).toBeNull()
  })

  test.each([[["wiki"]], [["cha", "chats"]], [[]]])(
    "%j does not open one of another kind, nor wakes it",
    async (kinds) => {
      const name = room()
      const keys = { TICKET_PUBLIC_KEYS: published({ ...K1, kinds }) }
      expect(await knockWith(keys, name, await byK1(name))).toEqual(REFUSED)
      expect(
        await inside(name, (sql) =>
          sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'meta'").toArray(),
        ),
      ).toEqual([])
    },
  )

  test("does not limit the other key in the list", async () => {
    const keys = [{ ...K1, kinds: ["test"] }, K2]
    expect(await verified(await byK1("test:1"), ...keys)).toMatchObject({
      kid: "k1",
      room: "test:1",
    })
    expect(await verified(await byK1("wiki:acme:1"), ...keys)).toBeNull()
    expect(await verified(await byK2("wiki:acme:1"), ...keys)).toMatchObject({
      kid: "k2",
      room: "wiki:acme:1",
    })
  })
})

describe("a refusal", () => {
  test("does not leave the connection in the room, which can sleep", async () => {
    const name = room()
    const iat = Date.now()
    await (await kick(name, "user:mal", iat)).text()
    const ws = await dial(name, await ticket(name, "user:mal", { iat }))
    ws.accept({ allowHalfOpen: true })
    await wait(50)
    expect(await badges(name)).toEqual([])
    await evictDurableObject(stubOf(name))
  })

  test("counts in the telemetry with its reason, and a malformed name does not reach the metric", async () => {
    const points: AnalyticsEngineDataPoint[] = []
    const METRICS = { writeDataPoint: (p = {}) => void points.push(p) }
    const name = room()
    for (const at of [name, "other acme"])
      await knockWith({ METRICS }, at, await byK1(room()))
    const { VERSION } = env
    expect(points.map(({ indexes, blobs }) => ({ indexes, blobs }))).toEqual([
      { indexes: ["admit"], blobs: [name, "chat", VERSION, "ticket", ""] },
      { indexes: ["admit"], blobs: ["unknown", "", VERSION, "ticket", ""] },
    ])
  })
})

describe("a read-only person", () => {
  test("does not write: closes with 4405 and nothing is saved", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("hi")
    await ana.heard("hi")
    const readers = [
      ["user:eve", {}],
      ["agent:writer", { by: "user:eve" }],
    ] as const
    for (const [actor, extra] of readers) {
      const eve = await Peer.open(name, actor, { ...extra, level: "read" })
      expect([eve.frames[0]?.level, eve.texts]).toEqual(["read", ["hi"]])
      eve.say("forged", "1")
      expect(await eve.out()).toEqual(READ_ONLY)
    }
    expect([await count(name, "log"), await count(name, "messages")]).toEqual([
      1, 1,
    ])
    const bruno = await Peer.open(name, "user:bruno")
    bruno.say("right", "1")
    await ana.heard("right")
    expect([ana.closed, ana.texts]).toEqual([null, ["hi", "right"]])
  })

  test("follows along and shows up in presence, without leaving an entry", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const eve = await Peer.open(name, "user:eve", { level: "read" })
    eve.here({ cursor: 1 })
    ana.here({ cursor: 2 })
    await until(() => ana.people.get(eve.me)?.state, "ana sees eve")
    await until(() => eve.people.get(ana.me)?.state, "eve sees ana")
    expect(await count(name, "log")).toBe(0)
    ana.say("hi")
    await eve.heard("hi")
    expect(eve.closed).toBeNull()
  })

  test("does not become a writer by asking in the URL", async () => {
    const name = room()
    const token = await ticket(name, "user:eve", { level: "read" })
    const headers = {
      upgrade: "websocket",
      "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
    }
    const url = `https://relay.test/rooms/${name}?level=write&sub=user:ana`
    expect(await answer(await worker.fetch(url, { headers }))).toBeNull()
    expect(await badges(name)).toMatchObject([
      { sub: "user:eve", level: "read" },
    ])
  })
})
