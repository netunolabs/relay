import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { KICK_HOLD_MS } from "@netunolabs/relay-contract"
import { expect, test } from "vitest"
import { DEFAULT_LIMITS } from "../../src/limits.ts"
import { env, wait } from "../harness.ts"
import { inPerson, kicksOf, personAt, roomsOf, someone } from "./crowd.ts"

const { maxAgeMs, sweepMs, turnMaxMs } = DEFAULT_LIMITS
const HOUR = 3_600_000
/** The least the kept time must cover: the last question still waits for another answer. */
const STAY = (maxAgeMs * 7) / 6 + sweepMs + 2 * turnMaxMs

const now = () => Date.now()
const enter = (name: string, room: string, iat = now(), names = [name]) =>
  personAt(name).enter(room, names, iat)
const ring = (name: string) => runDurableObjectAlarm(personAt(name))
const alarmOf = (name: string) =>
  inPerson(name, ({ storage }) => storage.getAlarm())

/** Pretends that the room was noted with this time. */
const setUntil = (name: string, room: string, until: number) =>
  inPerson(
    name,
    ({ storage }) =>
      void storage.sql.exec(
        "UPDATE rooms SET until = ? WHERE room = ?",
        until,
        room,
      ),
  )

const tablesOf = (name: string) =>
  inPerson(name, ({ storage }) =>
    storage.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master")
      .toArray()
      .map((t) => t.name)
      .filter((t) => !/^(_cf|sqlite)/.test(t)),
  )

test("the room stays noted for longer than anyone can be in it", async () => {
  const who = someone()
  const before = now()
  expect(await enter(who, "wiki:1")).toBe(true)
  expect((await roomsOf(who))["wiki:1"]).toBeGreaterThan(before + STAY)
})

test("entering again does not rewrite the row, until it stops covering the next connection", async () => {
  const who = someone()
  await enter(who, "wiki:1")
  const first = await roomsOf(who)
  await wait(20)
  await enter(who, "wiki:1")
  expect(await roomsOf(who)).toEqual(first)
  await setUntil(who, "wiki:1", now() + STAY)
  await enter(who, "wiki:1")
  expect((await roomsOf(who))["wiki:1"]).toBeGreaterThan(now() + STAY + HOUR)
})

test("the slack follows the limits of this relay", async () => {
  const who = someone()
  await enter(who, "wiki:1")
  const long = { maxAgeMs: 24 * HOUR }
  await inPerson(
    who,
    (_, person) =>
      void Object.assign(person, { env: { ...env, LIMITS: long } }),
  )
  await enter(who, "wiki:1")
  expect((await roomsOf(who))["wiki:1"]).toBeGreaterThan(now() + 28 * HOUR)
})

test("an agent shown through the API stays noted while it may be on the screen", async () => {
  const who = someone("agent")
  const short = { maxAgeMs: 1_000, sweepMs: 1_000, turnMaxMs: 1_000 }
  await inPerson(
    who,
    (_, person) =>
      void Object.assign(person, { env: { ...env, LIMITS: short } }),
  )
  await enter(who, "wiki:1")
  await setUntil(who, "wiki:1", now() + HOUR / 2)
  await enter(who, "wiki:1")
  expect((await roomsOf(who))["wiki:1"]).toBeGreaterThan(now() + HOUR)
})

test("the kick takes the rooms from before it, and refuses whoever was still to enter", async () => {
  const who = someone()
  const at = now()
  await enter(who, "wiki:1", at)
  await enter(who, "wiki:2", at)
  expect((await personAt(who).kick([who], at)).toSorted()).toEqual([
    ...["wiki:1", "wiki:2"],
  ])
  expect(await enter(who, "wiki:3", at)).toBe(false)
  expect(await enter(who, "wiki:1", at - 1)).toBe(false)
  expect(Object.keys(await roomsOf(who))).not.toContain("wiki:3")
  expect(await enter(who, "wiki:3", at + 1)).toBe(true)
})

test("repeated with an older time, it does not reopen the door", async () => {
  const who = someone()
  const at = now()
  await personAt(who).kick([who], at)
  await personAt(who).kick([who], at - 5_000)
  expect(await kicksOf(who)).toEqual({ [who]: at })
  expect(await enter(who, "wiki:1", at)).toBe(false)
})

test("the kick of a session only refuses whoever comes through it", async () => {
  const who = someone()
  const at = now()
  await personAt(who).kick(["session:s1"], at)
  expect(await enter(who, "wiki:1", at, [who, "session:s1"])).toBe(false)
  expect(await enter(who, "wiki:1", at, [who, "session:s2"])).toBe(true)
  expect(await enter(who, "wiki:1", at)).toBe(true)
})

test("only says the rooms where the person may still be, the most recent first", async () => {
  const who = someone()
  for (const room of ["wiki:1", "wiki:2", "wiki:3"]) await enter(who, room)
  await setUntil(who, "wiki:1", now() - 1)
  await setUntil(who, "wiki:3", now() + 2 * STAY)
  expect(await personAt(who).kick([who], now())).toEqual(["wiki:3", "wiki:2"])
})

test("what it knows survives a crash", async () => {
  const who = someone()
  const at = now()
  await enter(who, "wiki:1", at)
  await personAt(who).kick([who], at)
  await evictDurableObject(personAt(who))
  expect(await enter(who, "wiki:2", at)).toBe(false)
  expect(await personAt(who).kick([who], at)).toEqual(["wiki:1"])
})

test("the alarm takes what expired, and comes back for the rest", async () => {
  const who = someone()
  await enter(who, "wiki:1")
  await enter(who, "wiki:2")
  await personAt(who).kick([who], now() - KICK_HOLD_MS - 1)
  await setUntil(who, "wiki:1", now() - 1)
  const last = (await roomsOf(who))["wiki:2"]
  expect(await ring(who)).toBe(true)
  expect(await roomsOf(who)).toEqual({ "wiki:2": last })
  expect(await kicksOf(who)).toEqual({})
  // One ms later if the alarm of the old kick had already fired by itself.
  expect([last, Number(last) + 1]).toContain(await alarmOf(who))
})

test("a kick that is still valid holds the object", async () => {
  const who = someone()
  const at = now()
  await enter(who, "wiki:1")
  await personAt(who).kick([who], at)
  await setUntil(who, "wiki:1", now() - 1)
  await ring(who)
  expect(await roomsOf(who)).toEqual({})
  // Fired early, the alarm is scheduled again for 1 ms after its time.
  const left = ((await alarmOf(who)) ?? 0) - (at + KICK_HOLD_MS)
  expect([0, 1]).toContain(left)
  expect(await enter(who, "wiki:1", at)).toBe(false)
})

test("with nothing else, the object is gone, and can start over", async () => {
  const who = someone()
  await enter(who, "wiki:1")
  await personAt(who).kick([who], now() - KICK_HOLD_MS - 1)
  await setUntil(who, "wiki:1", now() - 1)
  await ring(who)
  expect(await tablesOf(who)).toEqual([])
  expect(await alarmOf(who)).toBeNull()
  expect(await enter(who, "wiki:2")).toBe(true)
  expect(Object.keys(await roomsOf(who))).toEqual(["wiki:2"])
  expect(await alarmOf(who)).not.toBeNull()
})

test("a name that was only kicked, without ever entering, is gone when the kick is no longer valid", async () => {
  const who = someone()
  expect(await personAt(who).kick([who], now() - KICK_HOLD_MS - 1)).toEqual([])
  await ring(who)
  expect(await tablesOf(who)).toEqual([])
})
