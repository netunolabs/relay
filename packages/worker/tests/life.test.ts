import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { Close, KICK_HOLD_MS } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import type { Badge } from "../src/room/door.ts"
import {
  abort,
  expire,
  type FakeApi,
  info,
  inside,
  kick,
  limit,
  mockApi,
  Peer,
  refusal,
  room,
  stubOf,
  ticket,
  tweakConversation,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const MINUTE = 60_000
/** How long a room with a conversation stays after the last person leaves. */
const TTL = 2 * 86_400_000

const ring = (name: string) => runDurableObjectAlarm(stubOf(name))
const alarmAt = (name: string) =>
  inside(name, (_, state) => state.storage.getAlarm())

const tables = (name: string) =>
  inside(name, (sql) =>
    sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      )
      .toArray()
      .map((t) => t.name)
      .filter((t) => !/^(_cf|sqlite)/.test(t)),
  )

/** Pretends that the last person left this long ago, with every ticket already expired. */
const age = (name: string, ms: number) =>
  inside(name, (sql) => {
    const idle = "INSERT OR REPLACE INTO meta (k, v) VALUES ('idle', ?)"
    sql.exec(idle, Date.now() - ms)
    sql.exec("DELETE FROM used")
  })

const delivered = (name: string) =>
  until(async () => {
    const { seq, pending } = await info(name)
    return seq > 0 && pending === 0
  }, "delivered")

const empty = (name: string) =>
  until(async () => {
    const open = await inside(name, (_, state) => state.getWebSockets().length)
    return open === 0
  }, "everyone left")
const noAlarm = (name: string) =>
  until(async () => (await alarmAt(name)) === null, "no alarm left")

async function writer(name: string, text: string) {
  const ana = await Peer.open(name, "user:ana")
  ana.say(text)
  await ana.heard(text)
  return ana
}

async function left(name: string, text: string) {
  const ana = await writer(name, text)
  await delivered(name)
  ana.ws.close(1000)
  await empty(name)
}

describe("a room that goes cold", () => {
  test("is gone entirely, and comes back from the API with the text, the order and the authors", async () => {
    const name = room()
    await left(name, "back")
    await until(async () => (await expire(name)).expired, "expired")
    expect(await tables(name)).toEqual([])
    await noAlarm(name)
    const bruno = await Peer.open(name, "user:bruno")
    expect(bruno.lines).toMatchObject([
      { seq: 1, actor: "user:ana", text: "back" },
    ])
    bruno.say("!")
    await delivered(name)
    expect(api.log(name).map((e) => [e.seq, e.actor])).toEqual([
      [1, "user:ana"],
      [2, "user:bruno"],
    ])
  })

  test("remembers, on coming back, the entries it already had: the repeated one does not get in again", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("one", "id-1")
    await delivered(name)
    ana.ws.close(1000)
    await until(async () => (await expire(name)).expired, "expired")
    const back = await Peer.open(name, "user:ana")
    back.say("one", "id-1")
    back.say("other", "id-2")
    await back.heard("other")
    expect(back.texts).toEqual(["one", "other"])
  })

  test("is only gone after the deadline, and whoever enters resets it", async () => {
    const name = room()
    await left(name, "x")
    await age(name, TTL - MINUTE)
    await ring(name)
    expect(await tables(name)).toContain("log")
    const waits = async () => ((await alarmAt(name)) ?? 0) - Date.now()
    await until(async () => (await waits()) > MINUTE / 2, "the last alarm")
    expect(await waits()).toBeLessThanOrEqual(MINUTE)
    const bruno = await Peer.open(name, "user:bruno")
    bruno.ws.close(1000)
    await empty(name)
    const whole = Date.now() + TTL - MINUTE / 2
    await until(async () => ((await alarmAt(name)) ?? 0) > whole, "restarted")
    await age(name, TTL + 1)
    await ring(name)
    expect(await tables(name)).toEqual([])
    await noAlarm(name)
  })

  test("stays with someone inside, with something under way or still to deliver", async () => {
    const name = room()
    api.sync = "down"
    const ana = await writer(name, "x")
    expect(await expire(name)).toEqual({ expired: false, pending: 1 })
    api.sync = "ok"
    expect(await expire(name)).toEqual({ expired: false, pending: 0 })
    let working = true
    await tweakConversation(name, {
      get busy() {
        return working
      },
    })
    ana.ws.close(1000)
    await empty(name)
    await age(name, 2 * TTL)
    await ring(name)
    expect(await expire(name)).toEqual({ expired: false, pending: 0 })
    expect(await alarmAt(name)).toBeLessThanOrEqual(Date.now() + MINUTE)
    working = false
    await age(name, 2 * TTL)
    await ring(name)
    expect(await tables(name)).toEqual([])
  })

  test("alone, with the API down, does not delete itself even after the deadline", async () => {
    const name = room()
    api.sync = "down"
    const ana = await writer(name, "pending")
    ana.ws.close(1000)
    await until(async () => (await info(name)).attempts > 0, "failed")
    await age(name, 2 * TTL)
    await ring(name)
    expect(await expire(name)).toEqual({ expired: false, pending: 1 })
    api.sync = "ok"
    expect((await expire(name)).pending).toBe(0)
    expect(api.texts(name)).toEqual(["pending"])
  })
})

describe("a room that sleeps or crashes", () => {
  const FALLS: [string, (name: string) => Promise<unknown>][] = [
    ["sleeps", (name) => evictDurableObject(stubOf(name))],
    ["crashes", abort],
  ]

  test.each(FALLS)(
    "%s, and still refuses the ticket already used",
    async (_, fall) => {
      const name = room()
      const token = await ticket(name, "user:ana")
      expect(await refusal(name, token)).toBeNull()
      await fall(name)
      expect(await refusal(name, token)).toEqual({
        code: Close.bad_ticket,
        reason: "ticket already used",
      })
    },
  )

  test.each(FALLS)(
    "%s, and still remembers who was kicked",
    async (_, fall) => {
      const name = room()
      const old = await ticket(name, "user:eve")
      const other = await ticket(name, "user:bruno")
      expect((await kick(name, "user:eve")).status).toBe(200)
      await fall(name)
      expect(await refusal(name, old)).toMatchObject({ code: Close.kicked })
      expect(await refusal(name, other)).toBeNull()
    },
  )

  test.each(FALLS)("%s, and delivers what was missing", async (_, fall) => {
    const name = room()
    api.sync = "down"
    await writer(name, "kept")
    await until(async () => (await info(name)).attempts > 0, "failed")
    await fall(name)
    expect(await info(name)).toMatchObject({ seq: 1, pending: 1 })
    // The room goes on trying in the meantime: what it remembers is every failure so far.
    const failures = () => api.batches.filter((b) => b.room === name).length
    const remembers = async () => (await info(name)).attempts === failures()
    await until(remembers, "every failure")
    api.sync = "ok"
    await until(() => api.texts(name).includes("kept"), "delivered")
    expect((await Peer.open(name, "user:bruno")).texts).toEqual(["kept"])
  })
})

describe("the sweep", () => {
  const badges = (name: string, change?: (who: Badge) => Badge) =>
    inside(name, (_, state) =>
      state.getWebSockets().map((ws) => {
        const who = ws.deserializeAttachment() as Badge
        if (change) ws.serializeAttachment(change(who))
        return who
      }),
    )
  const tooOld = { code: Close.bad_ticket, reason: "too old" }

  test("closes with 4401 only whoever is over the maximum age", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    await ring(name)
    await wait(50)
    expect([ana.closed, bruno.closed]).toEqual([null, null])
    await badges(name, (who) =>
      who.sub === "user:ana" ? { ...who, until: Date.now() - 1 } : who,
    )
    await ring(name)
    expect([await ana.out(), bruno.closed]).toEqual([tooOld, null])
  })

  test("passes again every minute when someone enters an empty room", async () => {
    const name = room()
    await left(name, "x")
    await age(name, 0)
    const far = Date.now() + 2 * MINUTE
    await until(async () => ((await alarmAt(name)) ?? 0) > far, "resting")
    await Peer.open(name, "user:bruno")
    expect(await alarmAt(name)).toBeLessThanOrEqual(Date.now() + MINUTE)
  })

  test("the maximum age is picked at random between 50 and 70 minutes", async () => {
    const name = room()
    for (let i = 0; i < 20; i++) await Peer.open(name, `user:p${i}`)
    const ages = (await badges(name)).map((w) => (w.until - w.since) / MINUTE)
    expect(ages).toHaveLength(20)
    expect(Math.min(...ages)).toBeGreaterThanOrEqual(50 - 0.01)
    expect(Math.max(...ages)).toBeLessThanOrEqual(70 + 0.01)
    expect(Math.max(...ages) - Math.min(...ages)).toBeGreaterThan(5)
  })

  test("forgets the expired ticket and kick, and only them", async () => {
    const name = room()
    await Peer.open(name, "user:ana")
    const now = Date.now()
    await inside(name, (sql) => {
      const held = now - KICK_HOLD_MS
      const spent = [now - 1, now + MINUTE]
      sql.exec("INSERT INTO used VALUES ('old', ?), ('new', ?)", ...spent)
      const out = [held - 1, held + MINUTE]
      sql.exec("INSERT INTO kicks VALUES ('old', ?), ('new', ?)", ...out)
    })
    await ring(name)
    const left = await inside(name, (sql) => {
      const names = "('old', 'new')"
      const both = `SELECT id FROM used WHERE id IN ${names} UNION ALL SELECT who FROM kicks`
      return sql.exec<{ id: string }>(both).toArray()
    })
    expect(left).toEqual([{ id: "new" }, { id: "new" }])
  })

  test("runs even with people writing nonstop", async () => {
    const name = room()
    await kick(name, "user:nobody")
    await limit(name, { sweepMs: 500 })
    api.delayMs = 100
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    const typing = setInterval(() => ana.closed || ana.say("a"), 20)
    try {
      const batches = () => api.batches.filter((b) => b.room === name)
      await until(() => batches().length > 5, "delivering")
      await badges(name, (who) => ({ ...who, until: Date.now() - 1 }))
      await until(() => ana.closed && bruno.closed, "too old")
    } finally {
      clearInterval(typing)
      api.delayMs = 0
    }
    expect([ana.closed, bruno.closed]).toEqual([tooOld, tooOld])
  })
})
