import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Log } from "../src/room/log.ts"
import {
  agentWrites,
  cool,
  DocPeer,
  delivered,
  FIELD,
  hear,
  limits,
  manyClients,
  onSnapshot,
  roomText,
  rowsOf,
  snapshotIn,
  within,
} from "./doc-peer.ts"
import {
  expire,
  type FakeApi,
  info,
  inside,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const PRUNING = { compactMs: 0, pruneAboveBytes: 0 }

/** Forty characters from Ana, each in its own entry. */
async function writer(name: string) {
  const ana = await DocPeer.join(name)
  ana.typeInRows("a".repeat(40))
  await ana.saved()
  return ana
}

/** How many entries each prune leaves from here on, until the room sleeps. */
async function leftovers(name: string): Promise<number[]> {
  const left: number[] = []
  await within(name, (o) => {
    const log = o.log as unknown as Log
    const { prune } = log
    log.prune = (...args) => {
      const more = prune.apply(log, args)
      left.push(log.after(0, 100, Infinity).length)
      return more
    }
  })
  return left
}

/** The alarm fires with the room idle for longer than it lasts empty. */
async function oneWeekLater(name: string) {
  await inside(name, (sql) => {
    sql.exec("UPDATE meta SET v = 1 WHERE k = 'idle'")
    sql.exec("DELETE FROM used")
  })
  await runDurableObjectAlarm(stubOf(name))
}

/** The room is gone for being idle. It may go by itself while the test looks. */
const cools = (name: string) =>
  until(async () => {
    await oneWeekLater(name).catch(() => {})
    return !(await info(name)).loaded
  }, "cold")

describe("the prune", () => {
  test("takes out what the API has in the log and in the snapshot, little by little", async () => {
    const name = wiki()
    await writer(name)
    const left = await leftovers(name)
    await limits(name, { ...PRUNING, pruneRows: 15 })
    await until(async () => (await rowsOf(name)) === 0, "pruned")
    expect(left).toEqual([27, 12, 0])
    expect(api.log(name)).toHaveLength(42)
  })

  test("does not happen while the room's database is small", async () => {
    const name = wiki()
    await writer(name)
    await limits(name, { ...PRUNING, pruneAboveBytes: 64_000_000 })
    await until(async () => (await snapshotIn(name)).sent === 42, "sent")
    await wait(200)
    expect(await rowsOf(name)).toBe(42)
  })

  test("leaves what is missing from the API's snapshot, or from its log", async () => {
    const name = wiki()
    const ana = await writer(name)
    let down = false
    onSnapshot(api, name, () =>
      down ? new Response("", { status: 503 }) : undefined,
    )
    await limits(name, PRUNING)
    await until(async () => (await rowsOf(name)) === 0, "pruned")
    down = true
    ana.typeInRows("bb")
    await until(async () => (await info(name)).pending === 0, "delivered")
    await wait(150)
    expect(await rowsOf(name)).toBe(2)
  })

  test("changes nothing for a room that wakes, counts and comes back cold", async () => {
    const name = wiki()
    const ana = await writer(name)
    await limits(name, PRUNING)
    await until(async () => (await rowsOf(name)) === 0, "pruned")
    await evictDurableObject(stubOf(name))
    expect((await info(name)).seq).toBe(42)
    expect(await roomText(name)).toBe("a".repeat(40))
    ana.type("b")
    await ana.saved()
    expect((await agentWrites(name, "c")).body.seq).toBe(44)
    ana.leave()
    await cool(name)
    const bia = await DocPeer.join(name, "user:bia")
    expect(bia.text).toBe(`${"a".repeat(40)}b\nc`)
    expect((await info(name)).seq).toBe(44)
    bia.type("d")
    await bia.saved()
    await delivered(name)
    expect(api.log(name)).toHaveLength(45)
    expect((await info(name)).stopped).toBeNull()
  })

  test("does not run in a loop when there is nothing left to take out", async () => {
    const name = wiki()
    const ana = await writer(name)
    await limits(name, PRUNING)
    await until(async () => (await rowsOf(name)) === 0, "pruned")
    const due = async () =>
      ((await inside(name, (_, state) => state.storage.getAlarm())) ?? 0) -
      Date.now()
    await until(async () => (await due()) > 30_000, "resting")
    expect(ana.closed).toBeNull()
  })
})

test("after the prune, the room still knows how much each one has spent in the day", async () => {
  const name = wiki()
  const ana = await writer(name)
  await limits(name, PRUNING)
  await until(async () => (await rowsOf(name)) === 0, "pruned")
  const spent = () => within(name, (o) => o.log.spentToday())
  const before = await spent()
  expect(before).toBeGreaterThan(400)
  await evictDurableObject(stubOf(name))
  expect(await spent()).toBe(before)
  ana.push(manyClients(1_000_000, 1_000))
  expect(await ana.refusal()).toMatchObject({ code: "clients" })
})

describe("a room with much that is not in the API's snapshot", () => {
  test("does not go cold until the snapshot gets there, and warns once", async () => {
    const name = wiki()
    const errors = hear("error")
    let down = true
    onSnapshot(api, name, () =>
      down ? new Response("", { status: 503 }) : undefined,
    )
    const ana = await writer(name)
    await limits(name, { compactMs: 0, coolBytes: 100 })
    ana.leave()
    await until(async () => (await info(name)).pending === 0, "delivered")
    await until(async () => (await info(name)).connections === 0, "empty")
    for (let i = 0; i < 3; i++) await oneWeekLater(name)
    expect((await info(name)).loaded).toBe(true)
    expect(errors(name, "snapshot-late")).toHaveLength(1)
    down = false
    await inside(name, (sql) =>
      sql.exec("DELETE FROM meta WHERE k GLOB '*.snapshot-retry'"),
    )
    await evictDurableObject(stubOf(name))
    await cools(name)
    expect(api.snapshots.get(name)?.text).toEqual({
      [FIELD]: "a".repeat(40),
    })
    expect(await roomText(name)).toBe("a".repeat(40))
  })

  test("also counts what each entry takes besides the text", async () => {
    const name = wiki()
    hear("error")
    onSnapshot(api, name, () => new Response("", { status: 503 }))
    const ana = await writer(name)
    const bytes = await inside(
      name,
      (sql) =>
        sql
          .exec<{ n: number }>("SELECT total(length(data)) AS n FROM log")
          .one().n,
    )
    await limits(name, { coolBytes: bytes + 1_000 })
    ana.leave()
    await until(async () => (await info(name)).pending === 0, "delivered")
    await until(async () => (await info(name)).connections === 0, "empty")
    for (let i = 0; i < 3; i++) await oneWeekLater(name)
    expect((await info(name)).loaded).toBe(true)
    await limits(name, { coolBytes: bytes + 5_000 })
    await cools(name)
  })

  test("does not stop anyone from writing", async () => {
    const name = wiki()
    onSnapshot(api, name, () => new Response("", { status: 503 }))
    const ana = await writer(name)
    await limits(name, { compactMs: 0, coolBytes: 100 })
    ana.type("b")
    await ana.saved()
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    expect((await expire(name)).expired).toBe(false)
  })
})
