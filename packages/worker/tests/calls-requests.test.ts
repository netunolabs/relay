import { listDurableObjectIds } from "cloudflare:test"
import { Close, type ConversationState } from "@netunolabs/relay-contract"
import { readCall, signedHeaders } from "@netunolabs/relay-contract/calls"
import { beforeEach, describe, expect, test } from "vitest"
import { version as release } from "../package.json"
import relay from "../src/index.ts"
import {
  CHAT,
  CHAT_BLOCK,
  env,
  info,
  inside,
  internal,
  mockApi,
  refusal,
  room,
  saidIn,
  sayAs,
  textPartsOf,
  ticket,
  wait,
  worker,
} from "./harness.ts"

beforeEach(() => {
  mockApi()
})

type Incoming = Parameters<typeof relay.fetch>[0]

const HOST = "https://relay.test"
const CAP = 5_000_000
const CHUNK = 64_000

const answerOf = async (res: Response) => ({
  status: res.status,
  body: (await res.json()) as unknown,
})

async function post(path: string, body: string, secret = env.INTERNAL_SECRET) {
  const url = HOST + path
  const headers = await signedHeaders(secret, "POST", url, body)
  return answerOf(await worker.fetch(url, { method: "POST", body, headers }))
}

const pathOf = (name: string, action: string) =>
  `/internal/rooms/${name}/${action}`
const sayBody = (extra: object = {}) =>
  JSON.stringify({
    ...{ conversation: CHAT, id: crypto.randomUUID() },
    ...{ actor: "agent:writer", by: "user:ana" },
    ...{ iat: Date.now(), parts: textPartsOf("from the agent"), ...extra },
  })
async function textsOf(name: string): Promise<string[]> {
  const res = await internal(name, "state", { block: CHAT_BLOCK })
  return ((await res.json()) as ConversationState).messages.map(saidIn)
}
const isBorn = (name: string) =>
  inside(name, (sql) => {
    const found = "SELECT 1 FROM sqlite_master WHERE name = 'meta'"
    return sql.exec(found).toArray().length > 0
  })

const BAD_REQUEST = { status: 400, body: { code: "bad_request" } }
const NOT_FOUND = { status: 404, body: { code: "not_found" } }

describe("the size of the body", () => {
  function endless() {
    const seen = { pulls: 0, cancelled: false }
    const source: UnderlyingSource<Uint8Array> = {
      async pull(c: ReadableStreamDefaultController<Uint8Array>) {
        seen.pulls++
        await wait(0)
        c.enqueue(new Uint8Array(CHUNK))
      },
      cancel() {
        seen.cancelled = true
      },
    }
    return { seen, body: new ReadableStream(source, { highWaterMark: 0 }) }
  }

  const url = HOST + pathOf("test:1", "message")
  const signed = () => signedHeaders(env.INTERNAL_SECRET, "POST", url, "x")
  const streamed = (headers: Record<string, string>, body: ReadableStream) =>
    new Request(url, { method: "POST", headers, body })

  test("of 5 MB passes, and one byte more is refused with 413", async () => {
    const name = room()
    const sized = (size: number) => {
      const body = sayBody({ pad: "" })
      return sayBody({ pad: "x".repeat(size - body.length) })
    }
    expect(await post(pathOf(name, "message"), sized(CAP + 1))).toEqual({
      status: 413,
      body: { code: "too_big" },
    })
    expect(await post(pathOf(name, "message"), sized(CAP))).toEqual({
      status: 200,
      body: { seq: 1 },
    })
  })

  test("is not read when the signature is not valid", async () => {
    const good = await signed()
    const old = String(Date.now() - 61_000)
    for (const headers of [
      {},
      await signedHeaders("anything", "POST", url, "x"),
      { ...good, "x-realtime-time": old },
    ]) {
      const { seen, body } = endless()
      const request = streamed(headers, body)
      expect(await readCall(env.INTERNAL_SECRET, request, CAP)).toEqual({
        refused: "unauthenticated",
      })
      await wait(20)
      expect([seen.pulls, request.bodyUsed]).toEqual([0, false])
    }
  })

  test("declared above the limit is not read either, even when signed", async () => {
    const { seen, body } = endless()
    const headers = { ...(await signed()), "content-length": String(CAP + 1) }
    const call = readCall(env.INTERNAL_SECRET, streamed(headers, body), CAP)
    expect(await call).toEqual({ refused: "too_big" })
    await wait(20)
    expect(seen.pulls).toBe(0)
  })

  test("endless and signed stops being read at the limit", async () => {
    const { seen, body } = endless()
    const request = streamed(await signed(), body)
    expect(await readCall(env.INTERNAL_SECRET, request, CAP)).toEqual({
      refused: "too_big",
    })
    await wait(20)
    expect(seen.pulls).toBeGreaterThan(1)
    expect(seen.pulls * CHUNK).toBeLessThanOrEqual(CAP + 2 * CHUNK)
    expect(seen.cancelled).toBe(true)
  })

  test("endless and unsigned does not hold up the Worker's response", async () => {
    const { seen, body } = endless()
    const res = await worker.fetch(streamed({}, body))
    expect(await answerOf(res)).toMatchObject({ status: 401 })
    expect(seen.pulls * CHUNK).toBeLessThan(CAP)
  })
})

describe("the signed call that makes no sense", () => {
  test("with a body that is not an object answers 400", async () => {
    const name = room()
    const paths = [
      pathOf(name, "message"),
      pathOf(name, "erase"),
      "/internal/kick",
    ]
    for (const path of paths)
      for (const body of ["", "{", "[]", "null", '"x"', "7", "true"])
        expect(await post(path, body), `${path} ${body}`).toEqual(BAD_REQUEST)
    expect(await isBorn(name)).toBe(false)
  })

  test("to delete the room without a valid time answers 400, and the conversation stays", async () => {
    const name = room()
    await sayAs(name, "stays")
    const seconds = Math.floor(Date.now() / 1000)
    const wrong = [undefined, null, "now", seconds, Date.now() + 0.5]
    for (const at of [...wrong, Date.now() + 70_000])
      expect(await answerOf(await internal(name, "erase", { at }))).toEqual(
        BAD_REQUEST,
      )
    expect(await textsOf(name)).toEqual(["stays"])
  })

  test("with an action that does not exist answers 404, without waking the room", async () => {
    const name = room()
    const actions = [
      ...["connect", "kick", "deleteAll", "constructor", "toString"],
      ...["say", "signal", "MESSAGE", "message%20", "message%2F"],
    ]
    for (const action of actions)
      expect(await post(pathOf(name, action), "{}"), action).toEqual(NOT_FOUND)
    for (const path of [
      ...["/internal", "/internal/rooms", `/internal/rooms/${name}`],
      ...[`/internal/kick/${name}`, `/internal/halls/${name}/message`],
    ])
      expect(await post(path, "{}"), path).toEqual(NOT_FOUND)
    const deeper = await worker.fetch(`${HOST}${pathOf(name, "message")}/x`)
    expect([deeper.status, await deeper.text()]).toEqual([404, "not found"])
    expect(await isBorn(name)).toBe(false)
  })

  const rooms = async () => (await listDurableObjectIds(env.ROOM)).length

  test("for a malformed room answers 404, and none is created", async () => {
    const before = await rooms()
    for (const bad of [
      ...["%20", "a%20b", "test:a%2Fb", "-a", ".a", ":a", "p%C3%A1gina:1"],
      ...["__proto__:a", "x".repeat(129)],
    ])
      expect(await post(pathOf(bad, "message"), sayBody()), bad).toEqual(
        NOT_FOUND,
      )
    expect(await rooms()).toBe(before)
  })

  test("works for any well-formed name, and each one is a room", async () => {
    const before = await rooms()
    const names = [
      ...["constructor:a", "constructor", "toString", "test", "TEST:1"],
      ...["test:1:2", "wiki:acme:42", "7", "x".repeat(128)],
    ]
    for (const name of names)
      expect(await post(pathOf(name, "message"), sayBody()), name).toEqual({
        status: 200,
        body: { seq: 1 },
      })
    expect(await rooms()).toBe(before + names.length)
  })

  test("that crashes the room midway answers 503, and the room comes back with what it had", async () => {
    const name = room()
    await sayAs(name, "stays")
    expect(await answerOf(await internal(name, "abort"))).toEqual({
      status: 503,
      body: { code: "unavailable" },
    })
    expect(await textsOf(name)).toEqual(["stays"])
  })

  test("with the test actions off does not crash or empty a room", async () => {
    const name = room()
    await sayAs(name, "stays")
    const { bootedAt } = await info(name)
    for (const action of ["abort", "expire"]) {
      const url = HOST + pathOf(name, action)
      const secret = env.INTERNAL_SECRET
      const headers = await signedHeaders(secret, "POST", url, "{}")
      const request = new Request(url, { method: "POST", body: "{}", headers })
      const res = await relay.fetch(request as Incoming, { ...env, DEBUG: "" })
      expect(await answerOf(res)).toEqual(NOT_FOUND)
    }
    expect(await textsOf(name)).toEqual(["stays"])
    expect((await info(name)).bootedAt).toBe(bootedAt)
  })
})

describe("the URL", () => {
  test("badly written answers 400, and not 500", async () => {
    for (const path of ["rooms/%E0%A4%A", "internal/rooms/%E0%A4%A/message"]) {
      const res = await worker.fetch(`${HOST}/${path}`)
      expect([res.status, await res.text()]).toEqual([400, "bad path"])
    }
  })

  test("of a malformed room, an accent included, opens none, even with a ticket for it", async () => {
    const before = (await listDurableObjectIds(env.ROOM)).length
    const names = [
      ...[" ", "a b", "a/b", "-a", ".a", ":acme", "café:1"],
      ...["__proto__:a", "x".repeat(129)],
    ]
    for (const name of names)
      expect(await refusal(name, await ticket(name, "user:ana")), name).toEqual(
        { code: Close.bad_ticket, reason: "ticket" },
      )
    expect((await listDurableObjectIds(env.ROOM)).length).toBe(before)
  })

  test("of a room with a free name opens, even one that JavaScript knows", async () => {
    for (const name of ["constructor", "toString:acme", "other:acme:1:2"])
      expect(await refusal(name, await ticket(name, "user:ana"))).toBeNull()
  })

  test("that does not exist answers 404", async () => {
    const paths = ["/", "/rooms", "/rooms/a/b", "/healthz/x", "/test-api"]
    for (const path of paths) {
      const res = await worker.fetch(HOST + path)
      expect([res.status, await res.text()], path).toEqual([404, "not found"])
    }
  })

  test("of the health check says the live version", async () => {
    expect(await answerOf(await worker.fetch(`${HOST}/healthz`))).toEqual({
      status: 200,
      body: {
        ...{ ok: true, version: env.VERSION, release },
        ...{ mode: "api", flaw: null },
      },
    })
  })
})
