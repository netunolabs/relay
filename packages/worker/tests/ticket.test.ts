import { listDurableObjectIds } from "cloudflare:test"
import {
  Close,
  fromBase64Url,
  SUBPROTOCOL,
  toBase64Url,
} from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  CHAT,
  dial,
  env,
  type FakeApi,
  inside,
  mockApi,
  Peer,
  rawTicket,
  refusal,
  room,
  textPartsOf,
  until,
  worker,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const enc = new TextEncoder()
const json = (o: object) => toBase64Url(enc.encode(JSON.stringify(o)))
const parse = (part = ""): object =>
  JSON.parse(new TextDecoder().decode(fromBase64Url(part)))
const now = () => Date.now() / 1000

const [publicKey] = JSON.parse(env.TICKET_PUBLIC_KEYS).keys as [{ x: string }]
const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair
const strangerKey = JSON.stringify(
  await crypto.subtle.exportKey("jwk", pair.privateKey),
)

const claims = (name: string, extra: object = {}) => ({
  jti: crypto.randomUUID(),
  sub: "user:ana",
  sid: "s1",
  name: "Ana",
  room: name,
  level: "write",
  iat: now(),
  exp: now() + 60,
  ...extra,
})
const agent = { sub: "agent:writer", by: "user:ana", sid: undefined }

const AT_THE_WORKER = { code: Close.bad_ticket, reason: "ticket" }
const UNTOUCHED = { born: false, sockets: 0, log: 0, used: 0 }

const trace = (name: string) =>
  inside(name, (sql, state) => {
    const tables = "SELECT 1 FROM sqlite_master WHERE name = 'log'"
    const born = sql.exec(tables).toArray().length > 0
    const count = (table: string) =>
      born ? sql.exec(`SELECT 1 FROM ${table}`).toArray().length : 0
    const sockets = state.getWebSockets().length
    return { born, sockets, log: count("log"), used: count("used") }
  })

const signedPart = async (name: string, header: object) =>
  `${json({ typ: "realtime-ticket+jwt", kid: "k1", ...header })}.${json({ aud: env.PUBLIC_URL, ...claims(name) })}`

async function hs256(name: string, secret: Uint8Array<ArrayBuffer>) {
  const text = await signedPart(name, { alg: "HS256" })
  const hmac = { name: "HMAC", hash: "SHA-256" }
  const key = await crypto.subtle.importKey("raw", secret, hmac, false, [
    "sign",
  ])
  const signature = await crypto.subtle.sign("HMAC", key, enc.encode(text))
  return `${text}.${toBase64Url(new Uint8Array(signature))}`
}

async function altered(name: string, change: object) {
  const token = await rawTicket(claims(name, { level: "read" }))
  const [head, body, signature] = token.split(".")
  return `${head}.${json({ ...parse(body), ...change })}.${signature}`
}

async function signedAs(name: string, signature: (good: string) => string) {
  const [head, body, good = ""] = (await rawTicket(claims(name))).split(".")
  return `${head}.${body}.${signature(good)}`
}

const headed = (header: object, key?: string) => (name: string) =>
  rawTicket(claims(name), header, key)
const saying = (extra: () => object) => (name: string) =>
  rawTicket(claims(name, extra()))

const FORGED: [string, (name: string) => Promise<string>][] = [
  ["that has expired", saying(() => ({ iat: now() - 62, exp: now() - 2 }))],
  ["from another key with the same kid", headed({}, strangerKey)],
  [
    "from another key, which comes in the header itself",
    headed({ jwk: { ...JSON.parse(strangerKey), d: undefined } }, strangerKey),
  ],
  ["with a kid we do not know", headed({ kid: "k9" })],
  ["without a kid", headed({ kid: undefined })],
  ["with an empty kid", headed({ kid: "" })],
  ["with a kid that is not text", headed({ kid: 1 })],
  [
    "with alg none and no signature",
    async (n) => `${await signedPart(n, { alg: "none" })}.`,
  ],
  ["with alg none and a good signature", headed({ alg: "none" })],
  [
    "in HS256 with the bytes of the public key",
    (n) => hs256(n, fromBase64Url(publicKey.x)),
  ],
  [
    "in HS256 with the JSON of the public key",
    (n) => hs256(n, enc.encode(JSON.stringify(publicKey))),
  ],
  ["with the old alg EdDSA", headed({ alg: "EdDSA" })],
  ["with a crit we do not understand", headed({ crit: ["b64x"], b64x: true })],
  ["with the typ of an access token", headed({ typ: "at+jwt" })],
  ["with the typ JWT", headed({ typ: "JWT" })],
  ["without a typ", headed({ typ: undefined })],
  ["for another audience", saying(() => ({ aud: "https://other.test" }))],
  ["without an audience", saying(() => ({ aud: undefined }))],
  ["with the level changed", (n) => altered(n, { level: "write" })],
  ["with the person changed", (n) => altered(n, { sub: "user:eve" })],
  ["without a signature", (n) => signedAs(n, () => "")],
  ["with a cut signature", (n) => signedAs(n, (s) => s.slice(0, 20))],
  ["with a made-up signature", (n) => signedAs(n, () => "A".repeat(86))],
  ["with only the content", async (n) => json(claims(n))],
]

// JSON accepts 1e999, which becomes Infinity: it is the way to ask for a ticket that never ends.
const endless = (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(
  "1e999",
)

const WRONG_CLAIMS: [string, () => object][] = [
  ["that lives for more than 2 min", () => ({ exp: now() + 121 })],
  [
    "that expires before it is issued",
    () => ({ iat: now() + 4, exp: now() + 2 }),
  ],
  ["that never expires", () => ({ exp: endless })],
  ["issued in the future", () => ({ iat: now() + 7, exp: now() + 60 })],
  ["without iat", () => ({ iat: undefined })],
  ["with iat as text", () => ({ iat: "now" })],
  ["without exp", () => ({ exp: undefined })],
  ["with exp as text", () => ({ exp: "2099-01-01" })],
  ["without a jti", () => ({ jti: undefined })],
  ["with an empty jti", () => ({ jti: "" })],
  ["of an agent without by", () => ({ ...agent, by: undefined })],
  ["of an agent with a sid", () => ({ ...agent, sid: "s1" })],
  [
    "of an agent on behalf of another",
    () => ({ ...agent, by: "agent:reviewer" }),
  ],
  ["of a person with by", () => ({ by: "user:bruno" })],
  ["of neither a person nor an agent", () => ({ sub: "system:realtime" })],
  ["on behalf of everyone", () => ({ sub: "*" })],
  ["with an empty person", () => ({ sub: "" })],
  ["with the person as an object", () => ({ sub: { toString: "x" } })],
  ["without a name", () => ({ name: undefined })],
  ["with a name of 201 characters", () => ({ name: "x".repeat(201) })],
  ["with level admin", () => ({ level: "admin" })],
  ["without a level", () => ({ level: undefined })],
]

describe("the signature and the header", () => {
  test("a right ticket enters, and leaves the jti spent", async () => {
    const name = room()
    expect(await refusal(name, await rawTicket(claims(name)))).toBeNull()
    expect(await trace(name)).toEqual({
      ...UNTOUCHED,
      born: true,
      sockets: 1,
      used: 1,
    })
  })

  test.each(FORGED)(
    "refuses a ticket %s, without waking the room",
    async (_, make) => {
      const name = room()
      expect(await refusal(name, await make(name))).toEqual(AT_THE_WORKER)
      expect(await trace(name)).toEqual(UNTOUCHED)
    },
  )

  test("none of them shows up in a room with people, or writes in it", async () => {
    const name = room()
    const bruno = await Peer.open(name, "user:bruno")
    const parts = textPartsOf("forged")
    for (const [, make] of FORGED) {
      const ws = await dial(
        name,
        await make(name),
        undefined,
        `?conversation=${CHAT}`,
      )
      ws.accept()
      try {
        ws.send(
          JSON.stringify({ t: "post", conversation: CHAT, id: "f", parts }),
        )
      } catch {}
    }
    bruno.say("hi")
    await until(() => api.log(name).length, "delivered")
    expect(bruno.texts).toEqual(["hi"])
    expect([...bruno.people.values()].map((p) => p.actor)).toEqual([
      "user:bruno",
    ])
    expect(await trace(name)).toEqual({
      born: true,
      sockets: 1,
      log: 1,
      used: 1,
    })
  })
})

describe("what the ticket says", () => {
  // With the clock running, a ticket from the future becomes valid on its way to the relay.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }))
  afterEach(() => void vi.useRealTimers())

  test("person, agent, 2 min exactly and a clock 4 s ahead pass", async () => {
    const name = room()
    const iat = now()
    const fine = [
      {},
      agent,
      { iat, exp: iat + 120 },
      { iat: iat + 4 },
      { name: "x".repeat(200) },
    ]
    for (const extra of fine)
      expect(
        await refusal(name, await rawTicket(claims(name, extra))),
      ).toBeNull()
    expect((await trace(name)).sockets).toBe(fine.length)
  })

  test.each(WRONG_CLAIMS)("refuses a ticket %s", async (_, change) => {
    const name = room()
    const token = await rawTicket(claims(name, change()))
    expect(await refusal(name, token)).toEqual(AT_THE_WORKER)
    expect(await trace(name)).toEqual(UNTOUCHED)
  })
})

const handshake = (path: string, headers: Record<string, string>) =>
  worker.fetch(`https://relay.test${path}`, {
    headers: { upgrade: "websocket", origin: "https://app.test", ...headers },
  })

async function answer({ status, webSocket: ws }: Response) {
  if (!ws) return { status }
  const { promise, resolve } = Promise.withResolvers<object>()
  ws.addEventListener("message", () => resolve({ status, in: true }))
  ws.addEventListener("close", ({ code, reason }) =>
    resolve({ status, code, reason }),
  )
  ws.accept()
  return promise
}

const knockAt = async (path: string, token: string) =>
  answer(
    await handshake(path, {
      "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
    }),
  )

const IN = { status: 101, in: true }
const REFUSED = { status: 101, ...AT_THE_WORKER }

describe("the room of the ticket", () => {
  test("refuses another room, and a list with the right room in it", async () => {
    const name = room()
    const token = await rawTicket(claims(name))
    for (const other of [room(), name.toUpperCase(), name.slice(0, -1)]) {
      expect(await refusal(other, token), other).toEqual(AT_THE_WORKER)
      expect(await trace(other)).toEqual(UNTOUCHED)
    }
    const list = await rawTicket(claims(name, { room: [name] }))
    expect(await refusal(name, list)).toEqual(AT_THE_WORKER)
    expect(await refusal(name, token)).toBeNull()
  })

  test("refuses a malformed name, accents included, even when signed for it, and no room is created", async () => {
    const id = crypto.randomUUID()
    const everyRoom = async () => (await listDurableObjectIds(env.ROOM)).length
    const before = await everyRoom()
    const names = [
      `test:acme/${id}`,
      `test:${id}/x`,
      `te/st:${id}`,
      `test:%2F${id}`,
      `:${id}`,
      `-${id}`,
      `.${id}`,
      ` test:${id}`,
      `test:${id} `,
      `test: ${id}`,
      `test:${id}\n`,
      `test:${id}\0`,
      `test:${id}?`,
      `test:${id}#x`,
      `test:${id},b`,
      `test:${"x".repeat(124)}`,
      "test:café",
      " ",
    ]
    for (const name of names)
      expect(
        await knockAt(
          `/rooms/${encodeURIComponent(name)}`,
          await rawTicket(claims(name)),
        ),
        name,
      ).toEqual(REFUSED)
    expect(await everyRoom()).toBe(before)
    const longest = `test:${"x".repeat(123)}`
    expect(await refusal(longest, await rawTicket(claims(longest)))).toBeNull()
    expect(await everyRoom()).toBe(before + 1)
  })

  test("a path with more or fewer segments does not lead to the room of the ticket", async () => {
    const name = room()
    const token = await rawTicket(claims(name))
    for (const path of [
      `/rooms/${name}/x`,
      `/rooms/${name.replace(":", "/")}`,
      `/rooms/${name}/connect`,
      "/rooms",
      "/rooms/",
      `/${name}`,
      `/Rooms/${name}`,
      `/%72ooms/${name}`,
      `//rooms/${name}`,
      `/rooms//${name}`,
      `/rooms/${name}/`,
    ])
      expect(await knockAt(path, token), path).toEqual({ status: 404 })
    for (const path of [
      `/rooms/${name}%2Fx`,
      `/rooms/${name}%2f`,
      `/rooms/${encodeURIComponent(encodeURIComponent(name))}`,
      `/rooms/${name}%00`,
    ])
      expect(await knockAt(path, token), path).toEqual(REFUSED)
    expect(await knockAt("/rooms/%E0%A4%A", token)).toEqual({ status: 400 })
    expect(await trace(name)).toEqual(UNTOUCHED)
    expect(await knockAt(`/rooms/${name}`, token)).toEqual(IN)
  })
})
