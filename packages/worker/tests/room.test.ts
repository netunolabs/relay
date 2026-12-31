import { evictDurableObject } from "cloudflare:test"
import { beforeEach, describe, expect, test } from "vitest"
import {
  expire,
  type FakeApi,
  info,
  mockApi,
  Peer,
  room,
  stubOf,
  testRoom,
  until,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const names = (p: Peer) => [...p.people.values()].map((h) => h.actor).sort()

describe("the environment", () => {
  test("the secrets do not show up in the `process.env` of the dependencies", () => {
    const { env: all = {} } = globalThis.process ?? {}
    for (const name of ["INTERNAL_SECRET", "CALLBACK_SECRET", "VERSION"])
      expect(all[name], name).toBeUndefined()
  })
})

describe("a room", () => {
  test("shows who is there, carries what each one says and delivers to the API", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    await until(() => names(ana).length === 2, "bruno arrived")
    expect(names(bruno)).toEqual(["user:ana", "user:bruno"])
    ana.here({ screen: "kb" })
    await until(
      () => JSON.stringify([...bruno.people.values()]).includes("kb"),
      "presence",
    )
    ana.say("hi")
    await bruno.heard("hi")
    bruno.say("hello")
    await Promise.all([ana, bruno].map((p) => p.heard("hello")))
    expect(ana.texts).toEqual(bruno.texts)
    await until(() => api.log(name).length === 2, "delivered")
    expect(api.log(name).map((e) => [e.seq, e.actor])).toEqual([
      [1, "user:ana"],
      [2, "user:bruno"],
    ])
    bruno.ws.close(1000)
    await until(() => names(ana).length === 1, "bruno left")
  })

  test("sleeps with the connections open and wakes with the presence and the log", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.here({ screen: "kb" })
    ana.say("first")
    await until(async () => (await info(name)).acked === 1, "delivered")
    await evictDurableObject(stubOf(name))
    const bruno = await Peer.open(name, "user:bruno")
    expect(bruno.texts).toEqual(["first"])
    const seen = [...bruno.people.values()].find((p) => p.actor === "user:ana")
    expect(seen?.state).toEqual({ screen: "kb" })
    ana.say("later")
    await bruno.heard("later")
  })

  test("for tests, keeps next to itself and comes back, without talking to the API", async () => {
    api.sync = "down"
    api.state = "down"
    const name = testRoom()
    const ana = await Peer.open(name, "user:ana")
    ana.say("hi")
    await until(async () => (await info(name)).acked === 1, "acknowledged")
    ana.ws.close(1000)
    await until(async () => (await expire(name)).expired, "expired")
    expect((await Peer.open(name, "user:bruno")).texts).toEqual(["hi"])
    const calls = [...api.asked, ...api.batches]
    expect(calls.filter((call) => call.room === name)).toEqual([])
  })
})
