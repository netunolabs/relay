import { beforeEach, describe, expect, test, vi } from "vitest"
import { Alarms } from "../src/room/alarms.ts"

const NOW = 1_766_400_000_000

function clock() {
  const setAlarm = vi.fn(async (_at: number) => {})
  const storage = { setAlarm, getAlarm: async () => null }
  const alarms = new Alarms(storage as unknown as DurableObjectStorage)
  return { alarms, set: () => setAlarm.mock.calls.map(([at]) => at - NOW) }
}

describe("the only alarm of the room", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] })
    return () => vi.useRealTimers()
  })

  test("keeps the earliest time anyone asked for, until it fires", () => {
    const { alarms, set } = clock()
    for (const at of [500, 900, 200, 500]) alarms.schedule(NOW + at)
    expect(set()).toEqual([500, 200])
    alarms.fired()
    alarms.schedule(NOW + 900)
    expect(set()).toEqual([500, 200, 900])
  })

  test("asked for in the past, goes to the next instant", () => {
    const { alarms, set } = clock()
    alarms.schedule(NOW - 1_000)
    expect(set()).toEqual([1])
  })

  test("is scheduled again if it did not fire within 1 s", () => {
    const { alarms, set } = clock()
    alarms.schedule(NOW + 100)
    vi.setSystemTime(NOW + 1_000)
    alarms.schedule(NOW + 60_000)
    expect([set(), alarms.lateMs]).toEqual([[100], 0])
    vi.setSystemTime(NOW + 1_100)
    expect(alarms.lateMs).toBe(1_000)
    alarms.schedule(NOW + 60_000)
    expect([set(), alarms.lateMs]).toEqual([[100, 60_000], 0])
  })

  test("does not schedule itself for its own time again after it fires early", () => {
    const { alarms, set } = clock()
    alarms.schedule(NOW + 500)
    vi.setSystemTime(NOW + 499)
    alarms.fired()
    alarms.schedule(NOW + 500)
    expect(set()).toEqual([500, 501])
  })

  test("nor when the time asked for had a fraction", () => {
    const { alarms, set } = clock()
    alarms.schedule(NOW + 500.7)
    vi.setSystemTime(NOW + 500)
    alarms.fired(NOW + 501)
    alarms.schedule(NOW + 500.7)
    expect(set()).toEqual([501, 502])
  })

  test("tells its time to a room that woke because it fired", () => {
    const { alarms, set } = clock()
    vi.setSystemTime(NOW + 499)
    alarms.fired(NOW + 500)
    alarms.schedule(NOW + 500)
    expect(set()).toEqual([501])
  })
})
