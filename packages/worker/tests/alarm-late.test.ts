import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { Close } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type FakeApi,
  info,
  inside,
  limit,
  mockApi,
  Peer,
  room,
  stubOf,
  until,
  wait,
} from "./harness.ts"

/** So far that no alarm fires by itself during a test. */
const SYNC_MS = 60_000

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

interface Insides {
  waking: number | null
  alarms: { at: number | null }
  wakeIn(ms: number): void
  alarm(): Promise<void>
}

const inRoom = <T>(
  name: string,
  run: (room: Insides, state: DurableObjectState) => T,
) =>
  runInDurableObject(stubOf(name), (o, state) =>
    run(o as unknown as Insides, state),
  )

const alarmOf = (name: string) =>
  inside(name, (_, { storage }) => storage.getAlarm())

/** Its time has passed, and it will never fire. */
const loseAlarm = (name: string) =>
  inRoom(name, ({ alarms }, { storage }) => {
    storage.sql.exec("UPDATE log SET at = at - ?", SYNC_MS)
    alarms.at = Date.now() - 1_100
    return storage.deleteAlarm()
  })

/** A room that has just saved "a", and whose alarm will never fire. */
async function stuck() {
  const name = room()
  await info(name)
  await limit(name, { conversationSyncMs: SYNC_MS })
  const ana = await Peer.open(name, "user:ana")
  ana.say("a")
  await ana.heard("a")
  await until(() => inRoom(name, (o) => o.waking === null), "the alarm is set")
  await loseAlarm(name)
  expect(api.texts(name)).toEqual([])
  return { name, ana }
}

describe("an alarm that did not fire", () => {
  test("the next message, whatever it is, stands in for it", async () => {
    const { name, ana } = await stuck()
    ana.here({ at: "doc" })
    await until(() => api.texts(name).length, "the delivery")
    expect(api.texts(name)).toEqual(["a"])
    const next = await until(() => alarmOf(name), "the next alarm")
    expect(next).toBeGreaterThan(Date.now())
  })

  test("so does a request from the API, and so does someone who closes the tab", async () => {
    const [asked, closed] = await Promise.all([stuck(), stuck()])
    await info(asked.name)
    closed.ana.ws.close(1000)
    await until(() => api.texts(asked.name).length, "the asked one")
    await until(() => api.texts(closed.name).length, "the closed one")
  })

  test("so does a write by the room itself, like that of an agent that answers", async () => {
    const { name } = await stuck()
    await inRoom(name, (o) => o.wakeIn(SYNC_MS))
    await until(() => api.texts(name).length, "the delivery")
  })

  test("the message of someone the sweep is about to close gets in first", async () => {
    const { name, ana } = await stuck()
    await inside(name, (_, state) => {
      for (const ws of state.getWebSockets())
        ws.serializeAttachment({ ...ws.deserializeAttachment(), until: 1 })
    })
    ana.say("b")
    expect((await ana.out()).code).toBe(Close.bad_ticket)
    await until(() => api.texts(name).length === 2, "both")
    expect(api.texts(name)).toEqual(["a", "b"])
  })

  test("when it fires while something stands in for it, it does not deliver again", async () => {
    const { name, ana } = await stuck()
    const { promise, resolve } = Promise.withResolvers<void>()
    let asked = 0
    api.on.set("sync", async (body) => {
      asked++
      await promise
      return Response.json({ outcome: "stored", last: JSON.parse(body).to })
    })
    ana.here({ at: "doc" })
    await until(() => asked, "the delivery")
    const late = inRoom(name, (o) => o.alarm())
    await wait(100)
    resolve()
    await late
    expect(asked).toBe(1)
    expect((await info(name)).pending).toBe(0)
  })

  test("and one that fires at that moment does not leave the room without an alarm", async () => {
    const { name, ana } = await stuck()
    const { promise, resolve } = Promise.withResolvers<void>()
    let asked = 0
    api.on.set("sync", async (body) => {
      asked++
      await promise
      return Response.json({ outcome: "stored", last: JSON.parse(body).to })
    })
    ana.say("b")
    await until(() => asked, "the delivery")
    await until(() => alarmOf(name), "the alarm of the second message")
    const late = runDurableObjectAlarm(stubOf(name))
    await until(async () => (await alarmOf(name)) === null, "it to fire")
    resolve()
    expect(await late).toBe(true)
    await until(() => alarmOf(name), "the next alarm")
  })
})
