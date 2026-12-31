import { evictDurableObject } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { hear } from "./doc-peer.ts"
import {
  abort,
  CHAT_BLOCK,
  type FakeApi,
  inConversation,
  info,
  inside,
  limit,
  mockApi,
  Peer,
  room,
  sayAs,
  stubOf,
  until,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const FULL = 50_000_000
const today = () => Math.floor(Date.now() / 86_400_000)

describe("the log of a day", () => {
  const spent = (name: string, change: object = {}) =>
    inConversation(name, ({ log }) => {
      Object.assign(log, change)
      return (log as unknown as { spent: number }).spent
    })
  const spend = (name: string, bytes: number) =>
    spent(name, { day: today(), spent: bytes })
  const delivered = (name: string) =>
    until(async () => (await info(name)).pending === 0, "delivered")

  /** The room refused this message because the day is full, and the connection goes on. */
  async function refused(peer: Peer, text: string) {
    const id = crypto.randomUUID()
    peer.say(text, id)
    const answer = () =>
      peer.frames.find((f) => f.id === id && f.t !== "message")
    expect(await until(answer, "refused")).toEqual({
      ...{ t: "refused", block: CHAT_BLOCK, id, code: "day" },
    })
    expect(peer.closed).toBeNull()
  }

  test("when full, refuses the message without closing anyone, is still full after the room crashes, and is back the next day", async () => {
    const [name, long] = [room(), "y".repeat(200)]
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    await spend(name, FULL - 200)
    ana.say("x")
    await bruno.heard("x")
    await delivered(name)
    await refused(ana, long)
    expect([bruno.closed, bruno.texts]).toEqual([null, ["x"]])

    await abort(name)
    const again = await Peer.open(name, "user:ana")
    expect(again.texts).toEqual(["x"])
    await refused(again, long)

    const yesterday = JSON.stringify([today() - 1, FULL, 1])
    await inside(name, (sql) =>
      sql.exec("UPDATE meta SET v = ? WHERE k = '1.spent'", yesterday),
    )
    await abort(name)
    const tomorrow = await Peer.open(name, "user:ana")
    tomorrow.say(long)
    await tomorrow.heard(long)
    expect([tomorrow.closed, tomorrow.texts]).toEqual([null, ["x", long]])
  })

  test("when full, starts over at midnight even with the room awake", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await spent(name, { day: today() - 1, spent: FULL })
    ana.say("x")
    await ana.heard("x")
    expect(await spent(name)).toBeLessThan(1_000)
  })

  test("when full, also refuses an agent's message, with 413", async () => {
    const name = room()
    await sayAs(name, "x")
    await spend(name, FULL)
    const res = await sayAs(name, "full")
    expect([res.status, await res.json()]).toEqual([413, { code: "day" }])
    expect((await info(name)).seq).toBe(1)
  })

  test("warns only once, even if the small one still fits and the large one does not", async () => {
    const errors = hear("error")
    const name = room()
    await sayAs(name, "open")
    await limit(name, { maxDayBytes: 20_000 })
    for (let i = 0; i < 3; i++) {
      expect((await sayAs(name, "x".repeat(30_000))).status).toBe(413)
      expect((await sayAs(name, "hi")).status).toBe(200)
    }
    expect(errors(name, "day-full")).toHaveLength(1)
    await limit(name, { maxDayBytes: 10 })
    vi.useFakeTimers({ now: Date.now() + 86_400_000, toFake: ["Date"] })
    expect((await sayAs(name, "tomorrow")).status).toBe(413)
    expect(errors(name, "day-full")).toHaveLength(2)
  })

  test("the count survives a crash with the API down", async () => {
    const name = room()
    api.sync = "down"
    const ana = await Peer.open(name, "user:ana")
    ana.say("x".repeat(3_000))
    await until(async () => (await info(name)).attempts > 0, "a failure")
    await abort(name)
    const again = await Peer.open(name, "user:ana")
    await limit(name, { maxDayBytes: 5_000 })
    await refused(again, "y".repeat(3_000))
  })

  test("and sleep, adding only once what was not delivered yet", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("delivered")
    await ana.heard("delivered")
    await delivered(name)
    api.sync = "down"
    ana.say("x".repeat(3_000))
    await until(() => ana.texts.length === 2, "said")
    const before = await spent(name)
    expect(before).toBeGreaterThan(3_000)
    for (let i = 0; i < 2; i++) {
      await evictDurableObject(stubOf(name))
      expect(await spent(name)).toBe(before)
    }
  })
})
