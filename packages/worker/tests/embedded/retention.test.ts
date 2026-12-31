import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { DOC } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Archive } from "../../src/archive/archive.ts"
import type { Env } from "../../src/env.ts"
import { Room } from "../../src/room/room.ts"
import {
  CHAT_BLOCK,
  env,
  expire,
  mockApi,
  Peer,
  room,
  testRoom,
  until,
} from "../harness.ts"
import {
  alarmOf,
  archiveOf,
  delivered,
  edit,
  inArchive,
  keptOf,
  lines,
  store,
  tablesOf,
} from "./shelf.ts"

const HOUR = 3_600_000
const DAY = 24 * HOUR
const WEEK = { ARCHIVE_DAYS: "7" }

beforeEach(() => {
  mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const ring = (name: string) => runDurableObjectAlarm(archiveOf(name))

/** Swaps the variables of the live archive. */
const configure = (name: string, change: Partial<Env>) =>
  runInDurableObject(
    archiveOf(name),
    (o: Archive) => void Object.assign(o, { env: { ...env, ...change } }),
  )

/** Pretends that the last write was this long ago. */
const age = (name: string, ms: number) =>
  inArchive(name, ({ storage }) =>
    storage.sql.exec(
      "UPDATE meta SET v = ? WHERE k = 'wrote'",
      Date.now() - ms,
    ),
  )

/** In how long its alarm fires. Without one, no comparison passes. */
const alarmIn = async (name: string) =>
  ((await alarmOf(name)) ?? Number.NaN) - Date.now()

/** An archive with two messages, written this long ago. */
async function written(change: Partial<Env>, ms: number, name = room()) {
  await configure(name, change)
  await store(name, lines(1, 2))
  await age(name, ms)
  return name
}

const isWhole = async (name: string) => (await keptOf(name)).last === 2

describe("without ARCHIVE_DAYS", () => {
  test("nothing expires, and the archive only looks again in a month", async () => {
    const name = await written({}, 3_650 * DAY)
    expect(await alarmIn(name)).toBeGreaterThan(29 * DAY)
    expect(await ring(name)).toBe(true)
    expect(await isWhole(name)).toBe(true)
    expect(await alarmIn(name)).toBeGreaterThan(29 * DAY)
  })
})

describe("with ARCHIVE_DAYS", () => {
  test("schedules a single alarm, and the writes that follow do not change it", async () => {
    const name = room()
    await configure(name, WEEK)
    await store(name, lines(1, 2))
    const at = await alarmOf(name)
    expect(await alarmIn(name)).toBeGreaterThan(7 * DAY)
    expect(await alarmIn(name)).toBeLessThanOrEqual(7 * DAY + HOUR)
    await store(name, lines(3, 4))
    expect(await alarmOf(name)).toBe(at)
  })

  test("when it fires early, the alarm is scheduled again for the right time", async () => {
    const name = await written(WEEK, 2 * DAY)
    await ring(name)
    expect(await isWhole(name)).toBe(true)
    const left = await alarmIn(name)
    expect(left).toBeGreaterThan(5 * DAY)
    expect(left).toBeLessThanOrEqual(5 * DAY + HOUR)
  })

  test("never expires early: the noted time may be one hour older than the write", async () => {
    const name = await written(WEEK, 7 * DAY + HOUR / 2)
    await ring(name)
    expect(await isWhole(name)).toBe(true)
  })

  test("when expired, with the room cold, is gone entirely, and the room can start over", async () => {
    const name = await written(WEEK, 8 * DAY)
    await store(name, [edit(1, 7)], DOC)
    await age(name, 8 * DAY)
    await ring(name)
    expect(await tablesOf(name)).toEqual([])
    expect(await alarmOf(name)).toBeNull()
    expect(await archiveOf(name).state(CHAT_BLOCK)).toMatchObject({ last: 0 })
    expect(await store(name, lines(1, 1))).toMatchObject({ last: 1 })
  })

  test("when expired, with someone in the room, waits one more day, and the room keeps delivering", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("one")
    await delivered(name)
    await configure(name, WEEK)
    await age(name, 8 * DAY)
    await ring(name)
    expect(await keptOf(name)).toMatchObject({ last: 1 })
    expect(await alarmIn(name)).toBeGreaterThan(23 * HOUR)
    expect(await alarmIn(name)).toBeLessThanOrEqual(DAY)
    ana.say("two")
    await delivered(name)
    expect(await keptOf(name)).toMatchObject({ last: 2 })
  })

  test("a hot room with nobody in it holds the archive too, until it goes cold", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("one")
    await delivered(name)
    ana.ws.close(1000)
    await configure(name, WEEK)
    await age(name, 8 * DAY)
    await ring(name)
    expect(await keptOf(name)).toMatchObject({ last: 1 })
    await until(async () => (await expire(name)).expired, "cold")
    await ring(name)
    expect(await tablesOf(name)).toEqual([])
  })

  test("with another JURISDICTION, the archive still asks the room that is next to it", async () => {
    const name = await written({ ...WEEK, JURISDICTION: "eu" }, 8 * DAY)
    const asked = vi.spyOn(Room.prototype, "isCold").mockReturnValue(false)
    await ring(name)
    expect(asked).toHaveBeenCalledOnce()
    expect(await isWhole(name)).toBe(true)
    asked.mockRestore()
  })

  test("if something uses it while the room answers, it stays", async () => {
    const name = await written(WEEK, 8 * DAY)
    const asked = vi.spyOn(Room.prototype, "isCold")
    // Over RPC, the caller waits for the answer in the same way, whether it is a promise or not.
    asked.mockImplementation((async () => {
      await archiveOf(name).state(CHAT_BLOCK)
      return true
    }) as unknown as () => boolean)
    await ring(name)
    expect(asked).toHaveBeenCalledOnce()
    expect(await isWhole(name)).toBe(true)
    asked.mockRestore()
    await ring(name)
    expect(await tablesOf(name)).toEqual([])
  })

  test("if the room does not answer, it stays, and asks again the next day", async () => {
    const name = await written(WEEK, 8 * DAY)
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const asked = vi.spyOn(Room.prototype, "isCold").mockImplementation(() => {
      throw new Error("debug fault")
    })
    await ring(name)
    expect(await isWhole(name)).toBe(true)
    expect(await alarmIn(name)).toBeGreaterThan(23 * HOUR)
    expect(error.mock.calls.map(([said]) => JSON.parse(said))).toMatchObject([
      { ev: "archive-failed", room: name, error: "Error: debug fault" },
    ])
    asked.mockRestore()
  })

  test("what was deleted stays deleted", async () => {
    const [name, whole] = [
      await written(WEEK, 8 * DAY),
      await written(WEEK, 8 * DAY),
    ]
    await store(name, [edit(1, 7)], DOC)
    const at = Date.now() - DAY
    await archiveOf(name).erase(at, CHAT_BLOCK)
    await archiveOf(whole).erase(at)
    for (const one of [name, whole]) {
      await age(one, 8 * DAY)
      await ring(one)
      expect(await archiveOf(one).state(CHAT_BLOCK)).toBeNull()
    }
    expect(await keptOf(name, DOC)).toMatchObject({ last: 0, rows: [] })
    expect((await keptOf(whole, DOC)).gone).toMatchObject({ at, room: true })
  })
})

describe("turned on later", () => {
  test("reaches an archive that nobody uses any more, the next time it looks", async () => {
    const name = await written({}, 40 * DAY)
    await configure(name, WEEK)
    await ring(name)
    expect(await tablesOf(name)).toEqual([])
  })

  test("and, in one that is in use, brings the alarm forward", async () => {
    const name = await written({}, 6 * DAY)
    await configure(name, WEEK)
    await archiveOf(name).state(CHAT_BLOCK)
    expect(await alarmIn(name)).toBeLessThanOrEqual(DAY + HOUR)
  })
})

describe("a test room", () => {
  test("lasts one day, whatever the configuration says, and leaves not even the mark", async () => {
    const name = await written({ ARCHIVE_DAYS: "30" }, 0, testRoom())
    expect(await alarmIn(name)).toBeLessThanOrEqual(DAY + HOUR)
    await archiveOf(name).erase(Date.now())
    await age(name, DAY + HOUR + 1)
    await ring(name)
    expect(await tablesOf(name)).toEqual([])
  })
})
