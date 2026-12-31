import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Backoff } from "../src/room/backoff.ts"
import { hear } from "./doc-peer.ts"
import {
  CHAT_BLOCK,
  env,
  type FakeApi,
  inConversation,
  info,
  inside,
  internal,
  mockApi,
  Peer,
  room,
  stubOf,
  tweak,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

interface Waiting {
  retry: { at: number; attempts: number }
  stopped: { said: number }
}

const DAY = 86_400_000

const inOutbox = <T>(name: string, run: (outbox: Waiting) => T) =>
  inConversation(name, ({ outbox }) => run(outbox as unknown as Waiting))

const ring = (name: string) => runDurableObjectAlarm(stubOf(name))
const alarmAt = (name: string) =>
  inside(name, (_, state) => state.storage.getAlarm())

/** Counts how many times the alarm fires from now on. */
async function rings(name: string) {
  let count = 0
  await runInDurableObject(stubOf(name), (o: DurableObject) => {
    const real = o.alarm?.bind(o)
    o.alarm = async (i) => {
      count++
      await real?.(i)
    }
  })
  return () => count
}

/** Ends the wait of the last failure and tries again now. */
async function retry(name: string) {
  await inOutbox(name, ({ retry }) => {
    retry.at = 0
  })
  await until(() => ring(name), "alarm")
}

const failed = (name: string, times = 1) =>
  until(async () => (await info(name)).attempts >= times, `failure ${times}`)
const stopped = (name: string) =>
  until(async () => (await info(name)).stopped, "stopped")
const delivered = (name: string) =>
  until(async () => {
    const { seq, pending } = await info(name)
    return seq > 0 && pending === 0
  }, "delivered")

/** Answers each batch of this room in place of the API, and counts how many came. */
function onSync(name: string, reply: () => Response) {
  const real = api.handle.bind(api)
  const seen = { posts: 0 }
  api.handle = async (request) => {
    const mine = (await request.clone().text()).includes(name)
    if (!mine || !request.url.endsWith("/sync")) return real(request)
    seen.posts++
    return reply()
  }
  return seen
}

describe("a stopped delivery", () => {
  test("keeps everything on a final refusal, and delivers on resume", async () => {
    const name = room()
    api.sync = "reject"
    const ana = await Peer.open(name, "user:ana")
    ana.say("refused")
    await stopped(name)
    ana.say("!")
    await ana.heard("!")
    api.sync = "ok"
    await wait(200)
    expect(api.log(name)).toEqual([])
    const resumed = await internal(name, "resume")
    expect(await resumed.json()).toEqual({ ok: true })
    await delivered(name)
    expect(api.texts(name)).toEqual(["refused", "!"])
    await evictDurableObject(stubOf(name))
    expect(await info(name)).toMatchObject({ loaded: true, stopped: null })
  })

  test("rests after the deadline and after sleep, and does not delete itself", async () => {
    const name = room()
    api.sync = "reject"
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    await stopped(name)
    ana.ws.close(1000)
    await wait(100)
    await evictDurableObject(stubOf(name))
    await stopped(name)
    const alarms = await rings(name)
    await inOutbox(name, ({ stopped }) => {
      stopped.said -= 1_800_000
    })
    await inside(name, (sql) => {
      const idle = "INSERT OR REPLACE INTO meta (k, v) VALUES ('idle', ?)"
      sql.exec(idle, Date.now() - 8 * DAY)
      sql.exec("DELETE FROM used")
    })
    await ring(name)
    await wait(500)
    expect(alarms()).toBeGreaterThan(0)
    expect(alarms()).toBeLessThan(4)
    const next = ((await alarmAt(name)) ?? 0) - Date.now()
    expect(next).toBeGreaterThan(1_700_000)
    expect(next).toBeLessThan(1_800_000)
    api.sync = "ok"
    await internal(name, "resume")
    await until(() => api.texts(name).includes("x"), "delivered")
  })

  test("warns once an hour, with people in the room and the alarm firing nonstop", async () => {
    const name = room()
    api.sync = "reject"
    const error = vi.spyOn(console, "error")
    const said = () =>
      error.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .filter((line) => line.room === name)
        .map((line) => line.ev)
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    const { at } = await stopped(name)
    for (let i = 0; i < 3; i++) await until(() => ring(name), "alarm")
    await evictDurableObject(stubOf(name))
    await until(() => ring(name), "alarm")
    expect(said()).toEqual(["outbox-stopped"])
    await inOutbox(name, ({ stopped }) => {
      stopped.said -= 3_600_000
    })
    for (let i = 0; i < 3; i++) await until(() => ring(name), "alarm")
    expect(said()).toEqual(["outbox-stopped", "outbox-stopped"])
    expect((await stopped(name)).at).toBe(at)
  })

  test("with the warning due and the alarm failing, waits instead of firing nonstop", async () => {
    const name = room()
    api.sync = "reject"
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    await stopped(name)
    await inOutbox(name, ({ stopped }) => {
      stopped.said -= 3_600_000
    })
    await tweak(name, {
      sweep: () => {
        throw new Error("invalid")
      },
    })
    const alarms = await rings(name)
    await until(() => ring(name), "alarm")
    await wait(500)
    expect(alarms()).toBeLessThan(5)
  })

  test.each(["def", "defg", "d"])(
    "stops when the API is ahead of the room, after saying %s",
    async (text) => {
      const name = room()
      const ana = await Peer.open(name, "user:ana")
      for (const letter of "abc") ana.say(letter)
      await ana.heard("c")
      await delivered(name)
      const other = api.log(name).map((e) => ({ ...e, seq: e.seq + 3, at: 1 }))
      api.fill(name, CHAT_BLOCK, [...api.log(name), ...other])
      for (const letter of text) ana.say(letter)
      await stopped(name)
      expect((await info(name)).acked).toBe(3)
    },
  )

  test.each([
    ["gap", 0, 4],
    ["gap", 9, 1],
    ["stored", 9, 1],
  ])(
    "stops when the API always answers %s %i",
    async (outcome, last, posts) => {
      const name = room()
      const sync = onSync(name, () => Response.json({ outcome, last }))
      const ana = await Peer.open(name, "user:ana")
      ana.say("x")
      const { detail } = await stopped(name)
      expect([detail, sync.posts]).toEqual([`api at ${last}, room at 1`, posts])
      expect((await info(name)).acked).toBe(0)
    },
  )

  test("stops when the log no longer has what is still to be delivered", async () => {
    const name = room()
    api.sync = "down"
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    await failed(name)
    await inside(name, (sql) => void sql.exec("DELETE FROM log"))
    await retry(name)
    expect((await stopped(name)).detail).toMatch(/no longer has the entries/)
  })
})

describe("the wait between failures", () => {
  test("survives sleep, with its time set", async () => {
    const name = room()
    api.sync = "down"
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    await failed(name)
    // The next wait is of half a minute or more: it does not end during the test.
    await inOutbox(name, ({ retry }) => {
      retry.attempts = 20
    })
    await retry(name)
    await failed(name, 21)
    const waiting = () =>
      inOutbox(name, ({ retry }) => [retry.attempts, retry.at])
    const before = await waiting()
    await evictDurableObject(stubOf(name))
    expect(await waiting()).toEqual(before)
    expect(await alarmAt(name)).toBeGreaterThanOrEqual(Number(before[1]) - 1)
  })

  test("grows up to one minute, and comes back the same from what was kept", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() })
    const [backoff, again] = [new Backoff(60_000), new Backoff(60_000)]
    for (const top of [2, 4, 8, 16, 32, 60, ...Array<number>(50).fill(60)]) {
      again.load(backoff.fail())
      expect([again.attempts, again.at]).toEqual([backoff.attempts, backoff.at])
      const waits = backoff.at - Date.now()
      expect(waits).toBeLessThanOrEqual(top * 1_000)
      expect(waits).toBeGreaterThanOrEqual(top * 500)
    }
  })

  test("an error inside the alarm does not lose it: it is scheduled again, and does not count as a delivery", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const said = () =>
      error.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .filter((line) => line.room === name)
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await tweak(name, {
      async work() {
        throw new Error("boom")
      },
    })
    ana.say("x")
    await until(() => said().length, "alarm failed")
    expect(said()).toMatchObject([{ ev: "alarm-failed", error: "Error: boom" }])
    const next = ((await alarmAt(name)) ?? 0) - Date.now()
    expect(next).toBeGreaterThan(0)
    expect(next).toBeLessThanOrEqual(60_000)
    expect(await info(name)).toMatchObject({ attempts: 0, pending: 1 })
    await runInDurableObject(stubOf(name), (o: DurableObject) => {
      delete (o as unknown as { work?: unknown }).work
    })
    await until(() => ring(name), "alarm")
    expect(api.texts(name)).toEqual(["x"])
  })

  test("a sweep that fails warns, and the delivery goes out all the same", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await tweak(name, {
      sweep() {
        throw new Error("boom")
      },
    })
    ana.say("x")
    await until(async () => {
      await ring(name)
      return api.texts(name).length
    }, "delivered")
    expect(api.texts(name)).toEqual(["x"])
    expect(error.mock.calls.flat().join()).toContain("sweep-failed")
    const at = await until(() => alarmAt(name), "alarm")
    const next = Number(at) - Date.now()
    expect(next).toBeGreaterThan(0)
    expect(next).toBeLessThanOrEqual(60_000)
  })

  test("only the delay changes the warning, and not how many times it failed", async () => {
    const name = room()
    api.sync = "down"
    const warn = vi.spyOn(console, "warn")
    const said = () =>
      warn.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .filter((line) => line.room === name)
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    await failed(name)
    await inOutbox(name, ({ retry }) => {
      Object.assign(retry, { attempts: 40, at: 0 })
    })
    // If the room tried first by itself, nothing is due for this one.
    await until(() => ring(name), "alarm")
    await failed(name, 41)
    // The room may have tried once more by itself before the 40.
    const before = said()
    const same = { ev: "outbox-retry", pending: 1, version: env.VERSION }
    expect(before).toMatchObject(before.map(() => same))
    expect(before[0]).toMatchObject({ attempts: 1 })
    expect(before.at(-1)).toMatchObject({ attempts: 41 })
    await inside(name, (sql) => void sql.exec("UPDATE log SET at = at - 3e5"))
    await retry(name)
    const [late, ...rest] = said().slice(before.length)
    expect([late, rest]).toMatchObject([{ ev: "outbox-late", pending: 1 }, []])
    expect(late.age).toBeGreaterThanOrEqual(300_000)
  })

  test("one not tried yet also warns that it is late, and only once", async () => {
    const name = room()
    const warned = hear("warn")
    const ana = await Peer.open(name, "user:ana")
    await tweak(name, { work: async () => {} })
    ana.say("x")
    await until(async () => (await info(name)).pending === 1, "written")
    await ring(name)
    expect(warned(name, "outbox-late")).toEqual([])
    await inside(name, (sql) => void sql.exec("UPDATE log SET at = at - 3e5"))
    for (let i = 0; i < 3; i++)
      await runInDurableObject(stubOf(name), (o) => o.alarm?.())
    expect(warned(name, "outbox-late")).toMatchObject([
      { block: CHAT_BLOCK, reason: "waiting", attempts: 0, pending: 1 },
    ])
  })
})
