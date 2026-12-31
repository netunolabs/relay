import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { Close, KICK_HOLD_MS } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { Badge } from "../src/room/door.ts"
import { Tab } from "./conversation-peer.ts"
import {
  abort,
  callRelay,
  inside,
  internal,
  limit,
  mockApi,
  refusal,
  stubOf,
  ticket,
  until,
  wiki,
} from "./harness.ts"

beforeEach(() => {
  mockApi()
})

const MINUTE = 60_000
const [ANA, BRUNO, EVE] = ["user:ana", "user:bruno", "user:eve"]
const REVOKED = { code: Close.kicked, reason: "revoked" }

async function kick(name: string, who: string[], at = Date.now()) {
  const res = await callRelay("kick", { who, rooms: [name], at })
  return [res.status, ((await res.json()) as { closed: number }).closed]
}
const erase = async (name: string, at = Date.now()) => {
  const res = await internal(name, "erase", { at })
  return [res.status, await res.json()]
}

const ring = (name: string) => runDurableObjectAlarm(stubOf(name))
const alarmAt = (name: string) =>
  inside(name, (_, state) => state.storage.getAlarm())
const badges = (name: string, change: (who: Badge) => Badge) =>
  inside(name, (_, state) => {
    for (const ws of state.getWebSockets())
      ws.serializeAttachment(change(ws.deserializeAttachment() as Badge))
  })
const memory = (name: string) =>
  inside(name, (sql) => {
    const names = "SELECT id FROM used UNION ALL SELECT who FROM kicks"
    return sql
      .exec<{ id: string }>(names)
      .toArray()
      .map((r) => r.id)
  })
const isBorn = (name: string) =>
  inside(name, (sql) => {
    const found = "SELECT 1 FROM sqlite_master WHERE name = 'meta'"
    return sql.exec(found).toArray().length > 0
  })
/** What the door remembers has already expired. */
const forgotten = (name: string) =>
  inside(name, (sql) => {
    sql.exec("UPDATE used SET until = ?", Date.now() - 1)
    sql.exec("UPDATE kicks SET at = ?", Date.now() - KICK_HOLD_MS - 1)
  })

const FALLS: [string, (name: string) => Promise<unknown>][] = [
  ["sleeps", (name) => evictDurableObject(stubOf(name))],
  ["crashes", abort],
]

describe("the kick of a room without any block", () => {
  test("closes only the connections of whoever it names", async () => {
    const name = wiki()
    const [ana1, ana2, bruno] = [
      await Tab.open(name, ANA, { sid: "s1" }),
      await Tab.open(name, ANA, { sid: "s2" }),
      await Tab.open(name, BRUNO),
    ]
    expect(await kick(name, ["session:s2"])).toEqual([200, 1])
    expect(await ana2.out()).toEqual(REVOKED)
    expect(await kick(name, [ANA], Date.now() - MINUTE)).toEqual([200, 0])
    expect([ana1.closed, bruno.closed]).toEqual([null, null])
    expect(await kick(name, [ANA])).toEqual([200, 1])
    expect(await ana1.out()).toEqual(REVOKED)
    expect(bruno.closed).toBeNull()
  })

  test.each([["stays up", async () => {}] as (typeof FALLS)[number], ...FALLS])(
    "in a room that nobody opened applies to the old ticket: the room %s",
    async (_, fall) => {
      const name = wiki()
      const [old, other] = [await ticket(name, EVE), await ticket(name, BRUNO)]
      expect(await kick(name, [EVE])).toEqual([200, 0])
      await fall(name)
      expect(await refusal(name, old)).toEqual(REVOKED)
      expect(await refusal(name, other)).toBeNull()
      const iat = Date.now() + 1
      expect(await refusal(name, await ticket(name, EVE, { iat }))).toBeNull()
    },
  )

  test.each(FALLS)(
    "a room that %s still refuses a ticket already used",
    async (_, fall) => {
      const name = wiki()
      const token = await ticket(name, ANA)
      expect(await refusal(name, token)).toBeNull()
      await fall(name)
      expect(await refusal(name, token)).toEqual({
        code: Close.bad_ticket,
        reason: "ticket already used",
      })
    },
  )

  test("on waking, whoever entered through a removed key leaves, and only that person", async () => {
    const name = wiki()
    const [intruder, ana] = [
      await Tab.open(name, "user:intruder"),
      await Tab.open(name, ANA),
    ]
    await badges(name, (who) =>
      who.sub === "user:intruder" ? { ...who, kid: "k0" } : who,
    )
    await evictDurableObject(stubOf(name))
    expect(await ring(name)).toBe(true)
    expect(await intruder.out()).toEqual({
      code: Close.bad_ticket,
      reason: "key removed",
    })
    expect(ana.closed).toBeNull()
  })
})

describe("deleting a room without any block", () => {
  test("takes everyone out, and the door still remembers", async () => {
    const name = wiki()
    const ana = await Tab.open(name, ANA)
    const old = await ticket(name, EVE)
    const at = Date.now()
    const late = await Tab.open(name, BRUNO, { iat: at + 4_000 })
    expect(await erase(name, at)).toEqual([200, { closed: 2 }])
    expect(await ana.out()).toEqual(REVOKED)
    expect(await late.out()).toEqual({ code: Close.kicked, reason: "erased" })
    expect(await memory(name)).toContain("*")
    await abort(name)
    expect(await refusal(name, old)).toEqual(REVOKED)
    const iat = Date.now() + 1
    expect(await refusal(name, await ticket(name, EVE, { iat }))).toBeNull()
  })

  test("that nobody opened also closes the door to old tickets", async () => {
    const name = wiki()
    const old = await ticket(name, EVE)
    expect(await erase(name)).toEqual([200, { closed: 0 }])
    expect(await refusal(name, old)).toEqual(REVOKED)
  })
})

describe("the sweep of a room without any block", () => {
  test("takes out whoever vanished and whoever is over age, and comes back in a minute", async () => {
    const name = wiki()
    const [ana, bruno, eve] = [
      await Tab.open(name, ANA),
      await Tab.open(name, BRUNO),
      await Tab.open(name, EVE),
    ]
    await badges(name, (who) =>
      who.sub === BRUNO ? { ...who, until: Date.now() - 1 } : who,
    )
    await ring(name)
    expect(await bruno.out()).toEqual({
      code: Close.bad_ticket,
      reason: "too old",
    })
    expect([ana.closed, eve.closed]).toEqual([null, null])
    const next = await alarmAt(name)
    expect(next).toBeGreaterThan(Date.now())
    expect(next).toBeLessThanOrEqual(Date.now() + MINUTE)
    await limit(name, { staleMs: -10_000 })
    await ring(name)
    expect((await ana.out()).code).toBe(Close.stale)
    expect((await eve.out()).code).toBe(Close.stale)
  })

  test("forgets what expired, and only that", async () => {
    const name = wiki()
    await Tab.open(name, ANA)
    await forgotten(name)
    await kick(name, [EVE])
    await ring(name)
    expect(await memory(name)).toEqual([EVE])
  })

  test("when empty, the room only wakes to forget, and then it is gone", async () => {
    const name = wiki()
    const ana = await Tab.open(name, ANA)
    await kick(name, [EVE])
    ana.ws.close(1000)
    await until(
      () => inside(name, (_, s) => s.getWebSockets().length === 0),
      "left",
    )
    await ring(name)
    const held = (await alarmAt(name)) ?? 0
    expect(held).toBeGreaterThan(Date.now() + MINUTE)
    expect(held).toBeLessThanOrEqual(Date.now() + KICK_HOLD_MS + 1)
    await forgotten(name)
    await ring(name)
    expect([await alarmAt(name), await isBorn(name)]).toEqual([null, false])
    await Tab.open(name, BRUNO)
    expect(await alarmAt(name)).toBeLessThanOrEqual(Date.now() + MINUTE)
  })

  test("is not put off by someone who enters a room that has just woken", async () => {
    const name = wiki()
    await Tab.open(name, ANA)
    const soon = Date.now() + MINUTE / 2
    await inside(name, (_, state) => state.storage.setAlarm(soon))
    await evictDurableObject(stubOf(name))
    await Tab.open(name, BRUNO)
    expect(await alarmAt(name)).toBe(soon)
  })

  test("that fails warns and comes back, without dropping anyone", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {})
    const name = wiki()
    const ana = await Tab.open(name, ANA)
    await inside(name, (sql) => sql.exec("ALTER TABLE used RENAME TO hidden"))
    expect(await ring(name)).toBe(true)
    expect(said.mock.calls.flat().join()).toContain("sweep-failed")
    said.mockRestore()
    await inside(name, (sql) => sql.exec("ALTER TABLE hidden RENAME TO used"))
    expect(await alarmAt(name)).toBeLessThanOrEqual(Date.now() + MINUTE)
    expect(ana.closed).toBeNull()
  })
})
