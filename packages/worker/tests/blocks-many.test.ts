import { evictDurableObject, runInDurableObject } from "cloudflare:test"
import { conversationBlock } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import {
  type FakeApi,
  inConversation,
  infoOf,
  internal,
  limit,
  mockApi,
  sayAs,
  stubOf,
  until,
  wiki,
} from "./harness.ts"
import { RawTab } from "./raw-tab.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const ANA = "user:ana"
const MAX = 500

const blocksOf = async (name: string) =>
  Object.keys((await infoOf(name)).blocks)
const delivered = (name: string) =>
  until(
    async () =>
      Object.values((await infoOf(name)).blocks).every((b) => !b.pending),
    "delivered",
    30_000,
  )

/** Does this to the conversations from `from` up to `to`, exclusive, ten at a time and in order. */
async function each(
  from: number,
  to: number,
  work: (conversation: string) => Promise<Response>,
) {
  for (let i = from; i < to; i += 10) {
    const some = Array.from({ length: Math.min(10, to - i) }, (_, j) => i + j)
    const all = await Promise.all(some.map((n) => work(`c${n}`)))
    for (const res of all) {
      expect(res.status).toBe(200)
      await res.text()
    }
  }
}

const load = (name: string) => (conversation: string) =>
  internal(name, "state", { block: conversationBlock(conversation) })

/** How much the room says it has written today, in bytes. */
const spent = (name: string) =>
  runInDurableObject(stubOf(name), (o: DurableObject) =>
    (o as unknown as { spentToday(): number }).spentToday(),
  ) as Promise<number>

describe("five hundred conversations in the room", () => {
  test("the next one takes the place of the one idle the longest, which comes back whole from the API", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA, "conversation=c0")
    await until(() => ana.opened.length, "in use")
    const first = await sayAs(name, "the most idle", { conversation: "c1" })
    expect(await first.json()).toEqual({ seq: 1 })
    await delivered(name)
    // Ten that load together have no order among themselves.
    for (const n of [2, 3]) await each(n, n + 1, load(name))
    await each(4, MAX, load(name))
    // This message refreshes c2, the second oldest: after c1, the next to leave is c3.
    await (await sayAs(name, "recent", { conversation: "c2" })).text()
    await delivered(name)
    expect(await blocksOf(name)).toHaveLength(MAX)
    const before = await spent(name)
    expect(before).toBeGreaterThan(0)

    ana.open("new")
    await until(() => ana.opened.includes("new"), "the 501st")
    const now = new Set(await blocksOf(name))
    expect(now.size).toBe(MAX)
    const names = ["c0", "c1", "c2", "c3", "new"]
    expect(
      names.filter((conversation) => now.has(conversationBlock(conversation))),
    ).toEqual([...["c0", "c2", "c3", "new"]])
    expect(await spent(name)).toBe(before)

    ana.open("c1")
    await until(() => ana.opened.includes("c1"), "back")
    expect(ana.of("conversation").at(-1)).toMatchObject({
      messages: [{ seq: 1, actor: "agent:writer" }],
    })
    expect(await blocksOf(name)).not.toContain("conversation:c3")
    expect([ana.closed, ana.of("shut")]).toEqual([null, []])

    await evictDurableObject(stubOf(name))
    expect(await blocksOf(name)).toHaveLength(MAX)
    expect(await spent(name)).toBe(before)
  })

  test("with none idle, the next one hears `limited`, and enters when one is delivered", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA)
    api.sync = "down"
    await each(0, MAX, (conversation) =>
      sayAs(name, "not delivered yet", { conversation }),
    )
    ana.open("new")
    await until(() => ana.of("shut").length, "no room")
    expect(ana.of("shut")).toEqual([
      { t: "shut", block: "conversation:new", code: "limited" },
    ])
    const call = await sayAs(name, "x", { conversation: "new" })
    expect([call.status, await call.json()]).toEqual([429, { code: "limited" }])
    ana.open("c7")
    await until(() => ana.opened.length, "the ones there still open")
    const blocks = await blocksOf(name)
    expect(blocks).toHaveLength(MAX)
    expect(blocks).not.toContain("conversation:new")
    expect(ana.closed).toBeNull()

    api.sync = "ok"
    // By now its next attempt may be far away.
    await inConversation(
      name,
      ({ outbox }) =>
        void Object.assign(Reflect.get(outbox, "retry"), { at: 0 }),
      "c9",
    )
    await (await internal(name, "resume", { block: "conversation:c9" })).text()
    const isDelivered = async () =>
      (await infoOf(name)).blocks["conversation:c9"]?.pending === 0
    await until(isDelivered, "one delivered")
    ana.open("new")
    await until(() => ana.opened.includes("new"), "room for one")
  }, 60_000)
})

test("switching conversations does not reset the day: what the one that left wrote still counts", async () => {
  const name = wiki()
  const ana = await RawTab.enter(name, ANA, "conversation=a")
  await until(() => ana.opened.length, "open")
  ana.post("a", "x".repeat(3_000))
  await until(() => ana.of("posted").length, "posted")
  await delivered(name)
  await limit(name, { maxDayBytes: 5_000 })
  await (await internal(name, "erase", { block: "conversation:a" })).text()
  await until(() => ana.of("shut").length, "gone")
  ana.open("b")
  await until(() => ana.opened.includes("b"), "another")
  const id = ana.post("b", "y".repeat(3_000))
  const refused = () => ana.of("refused").find((f) => f.id === id)
  expect(await until(refused, "refused")).toMatchObject({ code: "day" })
  ana.post("b", "fits")
  await until(() => ana.of("posted").length === 2, "a small one")

  await evictDurableObject(stubOf(name))
  await limit(name, { maxDayBytes: 5_000 })
  const again = ana.post("b", "y".repeat(3_000))
  const still = () => ana.of("refused").find((f) => f.id === again)
  expect(await until(still, "refused again")).toMatchObject({ code: "day" })
})
