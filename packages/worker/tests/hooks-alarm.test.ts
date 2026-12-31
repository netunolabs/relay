import { runDurableObjectAlarm } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type FakeApi,
  info,
  inside,
  mockApi,
  Peer,
  room,
  stubOf,
  tweakConversation,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const HOUR = 3_600_000
const DAY = 24 * HOUR

const ring = (name: string) => runDurableObjectAlarm(stubOf(name))
const alarmIn = async (name: string) => {
  const at = await inside(name, (_, state) => state.storage.getAlarm())
  return (at ?? 0) - Date.now()
}

/** Gives the block a chore, and counts how many times it ran. */
async function giveChore(
  name: string,
  { at, work = () => {} }: { at: () => number | null; work?: () => unknown },
) {
  const seen = { runs: 0 }
  await tweakConversation(name, {
    choreAt: at,
    async chore() {
      seen.runs++
      await work()
    },
  })
  return seen
}

describe("the chore of a block", () => {
  test("runs after the delivery, with everything already confirmed", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    let due: number | null = 0
    let had: string[] = []
    const chore = await giveChore(name, {
      at: () => due,
      work: () => {
        due = null
        had = api.texts(name)
      },
    })
    ana.say("a")
    ana.say("b")
    await until(() => chore.runs, "the chore")
    expect(had).toEqual(["a", "b"])
    expect((await info(name)).pending).toBe(0)
    await wait(200)
    expect(chore.runs).toBe(1)
  })

  test("runs also with the API down", async () => {
    const name = room()
    api.sync = "down"
    const ana = await Peer.open(name, "user:ana")
    let due: number | null = 0
    const chore = await giveChore(name, {
      at: () => due,
      work: () => {
        due = null
      },
    })
    ana.say("a")
    await until(() => chore.runs, "the chore")
    expect((await info(name)).attempts).toBeGreaterThan(0)
  })

  test("scheduled for later, wakes the room at its time, and not before", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const at = Date.now() + 30_000
    const chore = await giveChore(name, { at: () => at })
    ana.say("a")
    await until(async () => (await info(name)).acked === 1, "delivered")
    await until(async () => (await alarmIn(name)) > 1_000, "planned")
    const next = await alarmIn(name)
    expect(Math.abs(next - (at - Date.now()))).toBeLessThan(5_000)
    expect(chore.runs).toBe(0)
  })

  test("always due, follows the pace of the delivery, and not a loop", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const ran: number[] = []
    const work = () => void ran.push(Date.now())
    await giveChore(name, { at: () => 0, work })
    ana.say("a")
    await until(() => ran.length > 5, "the chore")
    const gaps = ran.slice(1).map((at, i) => at - (ran[i] ?? 0))
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(50)
  })

  test("that fails does not count as a delivery, nor tries again in a loop", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const chore = await giveChore(name, {
      at: () => 0,
      work: () => {
        throw new Error("no space left")
      },
    })
    ana.say("a")
    await until(() => chore.runs, "the chore")
    for (const text of ["b", "c"]) {
      ana.say(text)
      await until(() => api.texts(name).includes(text), `delivered ${text}`)
    }
    await wait(200)
    expect(chore.runs).toBe(1)
    expect(await info(name)).toMatchObject({ attempts: 0, pending: 0 })
    const lines = error.mock.calls
      .map(([text]) => String(text))
      .filter((text) => text.includes(name))
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      ...{ ev: "chore-failed", error: "Error: no space left" },
      block: "conversation:chat",
    })
    const next = await alarmIn(name)
    expect(next).toBeGreaterThan(30_000)
    expect(next).toBeLessThanOrEqual(60_000)

    await tweakConversation(name, { choreHeld: 0 })
    await until(() => ring(name), "alarm")
    expect(chore.runs).toBe(2)
  })
})

describe("a room that has been empty for a long time", () => {
  /** Empty, delivered and past its deadline: only this change to its block holds it. */
  async function idle(name: string, change: object) {
    const ana = await Peer.open(name, "user:ana")
    ana.say("a")
    await until(async () => (await info(name)).acked === 1, "delivered")
    ana.ws.close(1000)
    await until(async () => (await info(name)).connections === 0, "empty")
    await wait(150)
    // Before the deadline passes: the room's own alarm may come at any moment after it.
    await tweakConversation(name, change)
    await inside(name, (sql) => {
      const past = "INSERT OR REPLACE INTO meta (k, v) VALUES ('idle', ?)"
      sql.exec(past, Date.now() - 8 * DAY)
      sql.exec("DELETE FROM used")
    })
  }
  const isGone = (name: string) =>
    inside(name, (sql) => {
      const found = "SELECT 1 FROM sqlite_master WHERE name = 'meta'"
      return sql.exec(found).toArray().length === 0
    })

  test("does not go cold before the time that one of its blocks asks for", async () => {
    const name = room()
    let kept = Date.now() + HOUR
    await idle(name, { keptUntil: () => kept })
    await until(() => ring(name), "alarm")
    expect(await isGone(name)).toBe(false)
    const next = await alarmIn(name)
    expect(Math.abs(next - (kept - Date.now()))).toBeLessThan(5_000)
    kept = 0
    await until(() => ring(name), "alarm")
    expect(await isGone(name)).toBe(true)
  })

  test("does not go cold with something under way, and looks again every minute", async () => {
    const name = room()
    let working = true
    await idle(name, {
      get busy() {
        return working
      },
    })
    await until(() => ring(name), "alarm")
    expect(await isGone(name)).toBe(false)
    const next = await alarmIn(name)
    expect(next).toBeGreaterThan(30_000)
    expect(next).toBeLessThanOrEqual(60_000)
    working = false
    await until(() => ring(name), "alarm")
    expect(await isGone(name)).toBe(true)
  })
})
