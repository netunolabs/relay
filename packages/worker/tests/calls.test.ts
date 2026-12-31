import { type ConversationState, toBase64Url } from "@netunolabs/relay-contract"
import { readCall } from "@netunolabs/relay-contract/calls"
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest"
import relay from "../src/index.ts"
import {
  abort,
  CHAT,
  CHAT_BLOCK,
  env,
  type FakeApi,
  inside,
  internal,
  mockApi,
  Peer,
  room,
  saidIn,
  textPartsOf,
  wait,
  worker,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const HOST = "https://relay.test"
const enc = new TextEncoder()

interface Signing {
  path: string
  body?: string
  secret?: string
  method?: string
  time?: number | string
  id?: string
}

interface Sent {
  method: string
  url: string
  body: string
  headers: Record<string, string>
}

const digestOf = async (body: string) =>
  toBase64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(body))),
  )

// A second implementation of the signature: with the Worker's own, a mistake in it would pass on
// both sides.
async function sign({
  path,
  body = "",
  secret = env.INTERNAL_SECRET,
  method = "POST",
  time = Date.now(),
  id = crypto.randomUUID(),
}: Signing): Promise<Sent> {
  const digest = await digestOf(body)
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const text = `realtime.v1\n${time}\n${id}\n${method}\n${path}\n${digest}`
  const signature = await crypto.subtle.sign("HMAC", key, enc.encode(text))
  const headers = {
    "x-realtime-protocol": "realtime.v1",
    "x-realtime-id": id,
    "x-realtime-time": String(time),
    "x-realtime-digest": digest,
    "x-realtime-signature": toBase64Url(new Uint8Array(signature)),
  }
  return { method, url: HOST + path, body, headers }
}

type Fetch = (request: Request) => Promise<Response>
const live: Fetch = (request) => worker.fetch(request)
const withSecrets =
  (secrets: string): Fetch =>
  (request) =>
    relay.fetch(request as Parameters<typeof relay.fetch>[0], {
      ...env,
      INTERNAL_SECRET: secrets,
    })

async function send(sent: Sent, change: Partial<Sent> = {}, to = live) {
  const { url, ...init } = { ...sent, ...change }
  const res = await to(new Request(url, init))
  return { status: res.status, body: await res.json() }
}

const pathOf = (name: string, action: string) =>
  `/internal/rooms/${name}/${action}`
const sayBody = (text: string, extra: object = {}) =>
  JSON.stringify({
    ...{ conversation: CHAT, id: crypto.randomUUID() },
    ...{ actor: "agent:writer", by: "user:ana" },
    ...{ iat: Date.now(), parts: textPartsOf(text), ...extra },
  })
const sayCall = (name: string, extra: Partial<Signing> = {}) =>
  sign({
    path: pathOf(name, "message"),
    body: sayBody("from the agent"),
    ...extra,
  })
const replaced = (sent: Sent, headers: Record<string, string>): Sent => ({
  ...sent,
  headers: { ...sent.headers, ...headers },
})
const without = (sent: Sent, header: string): Sent => {
  const { [header]: _, ...headers } = sent.headers
  return { ...sent, headers }
}

async function textsOf(name: string): Promise<string[]> {
  const res = await internal(name, "state", { block: CHAT_BLOCK })
  return ((await res.json()) as ConversationState).messages.map(saidIn)
}
const isBorn = (name: string) =>
  inside(name, (sql) => {
    const found = "SELECT 1 FROM sqlite_master WHERE name = 'meta'"
    return sql.exec(found).toArray().length > 0
  })
const logOf = (name: string) =>
  inside(name, (sql) =>
    sql.exec("SELECT actor, by_actor, kind FROM log ORDER BY id").toArray(),
  )

/** Until the test ends, the clock only moves when it says so. */
function stopClock() {
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] })
  onTestFinished(() => void vi.useRealTimers())
}

const UNSIGNED = { status: 401, body: { code: "unauthenticated" } }
const REPEATED = { status: 200, body: { seq: 1, repeated: true } }

describe("the signature of an internal call", () => {
  test("when right, lets the message in", async () => {
    const name = room()
    expect(await send(await sayCall(name))).toEqual({
      status: 200,
      body: { seq: 1 },
    })
    expect(await textsOf(name)).toEqual(["from the agent"])
    expect(await logOf(name)).toEqual([
      { actor: "agent:writer", by_actor: "user:ana", kind: "message" },
    ])
  })

  const headers = ["id", "time", "digest", "signature"].map(
    (h) => `x-realtime-${h}`,
  )
  const later = async (name: string) =>
    replaced(await sayCall(name, { time: Date.now() - 1_000 }), {
      "x-realtime-time": String(Date.now()),
    })
  const cut = async (name: string) => {
    const call = await sayCall(name)
    const half = call.headers["x-realtime-signature"]?.slice(0, 22) ?? ""
    return replaced(call, { "x-realtime-signature": half })
  }
  test.each<[string, (name: string) => Promise<Sent>]>([
    [
      "without any header",
      async (n) => ({ ...(await sayCall(n)), headers: {} }),
    ],
    ...headers.map((h): [string, (name: string) => Promise<Sent>] => [
      `without ${h}`,
      async (n) => without(await sayCall(n), h),
    ]),
    [
      "with the secret of the other direction",
      (n) => sayCall(n, { secret: env.CALLBACK_SECRET }),
    ],
    ["with an unknown secret", (n) => sayCall(n, { secret: "anything" })],
    ["from 61 s ago", (n) => sayCall(n, { time: Date.now() - 61_000 })],
    ["from 61 s ahead", (n) => sayCall(n, { time: Date.now() + 61_000 })],
    [
      "with the time in seconds",
      (n) => sayCall(n, { time: Math.floor(Date.now() / 1000) }),
    ],
    ["with a negative time", (n) => sayCall(n, { time: -Date.now() })],
    ["with an empty id", (n) => sayCall(n, { id: "" })],
    ["with an id of 65 characters", (n) => sayCall(n, { id: "x".repeat(65) })],
    [
      "with an empty signature",
      async (n) => replaced(await sayCall(n), { "x-realtime-signature": "" }),
    ],
    [
      "with a signature that is not base64",
      async (n) =>
        replaced(await sayCall(n), { "x-realtime-signature": "%%%" }),
    ],
    ["with a cut signature", cut],
    ["with the time changed after signing", later],
    [
      "with the id changed after signing",
      async (n) =>
        replaced(await sayCall(n), { "x-realtime-id": crypto.randomUUID() }),
    ],
  ])(
    "%s is refused with 401, and the room is not even created",
    async (_, make) => {
      stopClock()
      const name = room()
      expect(await send(await make(name))).toEqual(UNSIGNED)
      expect(await isBorn(name)).toBe(false)
    },
  )

  test.each([
    ["of another version", { "x-realtime-protocol": "realtime.v2" }],
    ["without saying the version", { "x-realtime-protocol": "" }],
  ])("%s hears 426, and the room is not even created", async (_, headers) => {
    const name = room()
    expect(await send(replaced(await sayCall(name), headers))).toEqual({
      ...{ status: 426, body: { code: "unsupported" } },
    })
    expect(await isBorn(name)).toBe(false)
  })

  test("59 s off our clock is accepted", async () => {
    stopClock()
    const name = room()
    for (const ms of [-59_000, 59_000]) {
      const call = await sayCall(name, { time: Date.now() + ms })
      expect((await send(call)).status).toBe(200)
    }
    expect(await textsOf(name)).toHaveLength(2)
  })

  test("during a secret swap both work, and the one that left no longer does", async () => {
    const name = room()
    const [old, next] = [env.INTERNAL_SECRET, "new-secret"]
    const during = withSecrets(`${next},${old}`)
    for (const secret of [old, next]) {
      const call = await sayCall(name, { secret })
      expect((await send(call, {}, during)).status).toBe(200)
    }
    const list = await sayCall(name, { secret: `${next},${old}` })
    expect(await send(list, {}, during)).toEqual(UNSIGNED)
    expect(await send(await sayCall(name), {}, withSecrets(next))).toEqual(
      UNSIGNED,
    )
    expect(await textsOf(name)).toHaveLength(2)
  })

  test("reused for another room, action, body, method or URL is refused, and the original still works", async () => {
    const [name, other] = [room(), room()]
    const good = await sayCall(name)
    const { url, headers, body: said } = good
    const swapped = sayBody("forged")
    for (const url of [
      HOST + pathOf(other, "message"),
      HOST + pathOf(name, "erase"),
      `${HOST}/internal/kick`,
      `${good.url}?x=1`,
    ])
      expect(await send(good, { url }), url).toEqual(UNSIGNED)
    expect(await send(good, { body: swapped })).toEqual(UNSIGNED)
    const forged = replaced(good, {
      "x-realtime-digest": await digestOf(swapped),
    })
    expect(await send(forged, { body: swapped })).toEqual(UNSIGNED)
    const get = await sayCall(name, { method: "GET" })
    expect(await send(get, { method: "POST" })).toEqual(UNSIGNED)
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      expect(await send(good, { method })).toEqual({
        status: 405,
        body: { code: "bad_method" },
      })
      const request = new Request(url, { method, headers, body: said })
      expect(await readCall(env.INTERNAL_SECRET, request, 10_000)).toEqual({
        refused: "unauthenticated",
      })
    }
    expect([await isBorn(name), await isBorn(other)]).toEqual([false, false])
    expect((await send(good)).status).toBe(200)
    expect(await textsOf(name)).toEqual(["from the agent"])
  })

  test("kicks nobody without the signature", async () => {
    const name = room()
    await Peer.open(name, "user:ana")
    const body = JSON.stringify({ who: ["*"], rooms: [name], at: Date.now() })
    const kick = { path: "/internal/kick", body }
    expect(await send(await sign({ ...kick, secret: "anything" }))).toEqual(
      UNSIGNED,
    )
    const kept = await inside(name, (sql, state) => [
      state.getWebSockets().length,
      sql.exec("SELECT * FROM kicks").toArray(),
    ])
    expect(kept).toEqual([1, []])
    expect(await send(await sign(kick))).toEqual({
      status: 200,
      body: { rooms: 1, closed: 1 },
    })
  })
})

describe("the same call twice", () => {
  test("writes only once, also after the room crashes", async () => {
    const name = room()
    const call = await sayCall(name)
    expect((await send(call)).status).toBe(200)
    const before = await logOf(name)
    expect(await send(call)).toEqual(REPEATED)
    await abort(name)
    expect(await send(call)).toEqual(REPEATED)
    expect(await logOf(name)).toEqual(before)
    expect(await textsOf(name)).toEqual(["from the agent"])
  })

  test("from a clock that runs ahead too, while the signature is valid", async () => {
    stopClock()
    const call = await sayCall(room(), { time: Date.now() + 59_000 })
    expect((await send(call)).status).toBe(200)
    vi.setSystemTime(Date.now() + 70_000)
    expect(await send(call)).toEqual(REPEATED)
  })

  test("at the same time, writes only once", async () => {
    const name = room()
    const call = await sayCall(name)
    const all = await Promise.all([send(call), send(call), send(call)])
    const repeated = all.filter((a) => "repeated" in (a.body as object))
    expect(repeated).toEqual([REPEATED, REPEATED])
    const first = all.find((a) => !repeated.includes(a))
    expect(first).toEqual({ status: 200, body: { seq: 1 } })
    expect(await textsOf(name)).toEqual(["from the agent"])
  })

  test("arrives only once at whoever is in the room", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const call = await sayCall(name)
    expect((await send(call)).status).toBe(200)
    expect(await send(call)).toEqual(REPEATED)
    await send(await sayCall(name, { body: sayBody("end") }))
    await ana.heard("end")
    expect(ana.texts).toEqual(["from the agent", "end"])
  })

  test("signed again with the same message id, returns the number of the first", async () => {
    const name = room()
    const { body } = await sayCall(name)
    await send(await sayCall(name, { body }))
    await send(await sayCall(name, { body: sayBody("other") }))
    expect(await send(await sayCall(name, { body }))).toEqual(REPEATED)
    expect(await textsOf(name)).toEqual(["from the agent", "other"])
  })

  test("with the room deleted in between does not bring the message back", async () => {
    const name = room()
    const erase = async () =>
      send(
        await sign({
          path: pathOf(name, "erase"),
          body: JSON.stringify({ at: Date.now() }),
        }),
      )
    // One read before the delete, and one timed after it: the API stops the second, because the room
    // is gone there.
    const before = await sayCall(name)
    const after = await sayCall(name, {
      body: sayBody("later", { iat: Date.now() + 3_000 }),
    })
    for (const call of [before, after])
      expect((await send(call)).status).toBe(200)
    expect((await erase()).status).toBe(200)
    const gone = { code: "not_found" }
    api.on.set("state", () => Response.json(gone, { status: 404 }))
    const revoked = { status: 403, body: { code: "revoked" } }
    const missing = { status: 404, body: gone }
    expect(await send(after)).toEqual(missing)
    api.on.delete("state")
    api.fill(name, CHAT_BLOCK, [])
    await wait(1_100)
    expect(await send(before)).toEqual(revoked)
    expect(await send(await sayCall(name, { body: before.body }))).toEqual(
      revoked,
    )
    expect(await logOf(name)).toEqual([])
  })

  test("that failed because the API was down can be repeated", async () => {
    stopClock()
    const name = room()
    const call = await sayCall(name)
    const down = { status: 503, body: { code: "unavailable" } }
    api.state = "down"
    expect(await send(call)).toEqual(down)
    api.state = "ok"
    // For a second, whoever insists is refused at once, without another request to the API.
    expect([await send(call), api.asked.length]).toEqual([down, 1])
    vi.setSystemTime(Date.now() + 1_100)
    expect((await send(call)).status).toBe(200)
    expect(await textsOf(name)).toEqual(["from the agent"])
  })

  test("that reads answers again", async () => {
    const body = JSON.stringify({ block: CHAT_BLOCK })
    const call = await sign({ path: pathOf(room(), "state"), body })
    const empty = { status: 200, body: { seq: 0, messages: [], answering: [] } }
    expect([await send(call), await send(call)]).toEqual([empty, empty])
  })
})

test.each([
  ["history", { conversation: CHAT }],
  ["archive", { block: CHAT_BLOCK }],
])(
  "in api mode, `%s` is disabled: your app has the messages",
  async (action, asked) => {
    const res = await internal(room(), action, asked)
    expect([res.status, await res.json()]).toEqual([409, { code: "disabled" }])
  },
)
