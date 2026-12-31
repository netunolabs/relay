import { afterEach, expect, test, vi } from "vitest"
import type { KickEverywhere } from "../src/index.ts"
import { errorOf, FakeRelay, refusal, tick } from "./fake-relay.ts"

const names = (count: number) =>
  Array.from({ length: count }, (_, i) => `wiki:acme:${i}`)
const people = (count: number) =>
  Array.from({ length: count }, (_, i) => `user:p${i}`)
const kickOf = (change: Partial<KickEverywhere> = {}): KickEverywhere => ({
  ...{ who: ["user:ana"], at: Date.now(), ...change },
})
const partial = (...failed: string[]) => refusal("incomplete", { failed })
const drop = () => undefined

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test("without the rooms, a single request takes the person out of every room they entered", async () => {
  const fake = await FakeRelay.open()
  const relay = fake.client()
  const rooms = ["wiki:acme:1", "wiki:acme:2"]
  const enter = async (room: string, iat: number) => {
    const { ticket } = await relay.createTicket({
      ...{ person: "user:ana", session: "s1", name: "Ana" },
      ...{ room, level: "write", iat },
    })
    return fake.knock(ticket, room)
  }
  const at = Date.now()
  for (const room of rooms) expect(await enter(room, at)).toBe("entered")
  const kick = kickOf({ at })
  await relay.kick(kick)
  expect(fake.calls).toEqual([{ path: "kick", body: kick }])
  for (const room of rooms) {
    expect(await enter(room, at)).toBe("kicked")
    expect(await enter(room, at + 1)).toBe("entered")
  }
})

test("if rooms were missed, goes on with only those, with the same time", async () => {
  const fake = await FakeRelay.open()
  const [who, person] = [["user:ana", "session:s1"], "user:ana"]
  const kick = kickOf({ who, person })
  fake.next.push(
    () => partial("test:a", "test:b"),
    () => partial("test:b"),
  )
  await fake.client().kick(kick)
  // With the rooms, `person` does not apply: each one finds the session itself.
  const { at } = kick
  expect(fake.calls.map((c) => c.body)).toEqual([
    kick,
    { who, at, rooms: ["test:a", "test:b"] },
    { who, at, rooms: ["test:b"] },
  ])
})

test("if many were missed, they go in batches, each one once", async () => {
  const fake = await FakeRelay.open()
  const rooms = names(1_200)
  fake.next.push(() => partial(...rooms))
  await fake.client().kick(kickOf())
  const sent = fake.calls.slice(1).map((c) => c.body.rooms as string[])
  expect(sent.map((s) => s.length)).toEqual(Array(48).fill(25))
  expect(new Set(sent.flat())).toEqual(new Set(rooms))
})

test("before there is a list, what drops is repeated as it was", async () => {
  const fake = await FakeRelay.open()
  const kick = kickOf()
  fake.next.push(
    drop,
    () => refusal("incomplete"),
    () => partial("test:a"),
  )
  await fake.client().kick(kick)
  expect(fake.calls.map((c) => c.body)).toEqual([
    ...Array(3).fill(kick),
    { ...kick, rooms: ["test:a"] },
  ])
})

test("gives up after eight times, and the empty list says that nobody knows which were missed", async () => {
  const relay = (await FakeRelay.open()).client()
  // With the clock moved ahead, a real connection would also pass its own deadlines.
  vi.useFakeTimers({ toFake: ["setTimeout"] })
  const fetched = vi.spyOn(globalThis, "fetch")
  fetched.mockRejectedValue(new TypeError("the network went down"))
  const failure = errorOf(relay.kick(kickOf()))
  const isDone = failure.then(() => true)
  while (!(await Promise.race([isDone, tick()])))
    await vi.advanceTimersByTimeAsync(1_000)
  const want = { code: "unreachable", status: 0, failed: [] }
  expect(await failure).toEqual(want)
  expect(fetched).toHaveBeenCalledTimes(8)
})

test("with the index off, the refusal comes at once", async () => {
  const fake = await FakeRelay.open()
  fake.next.push(() => refusal("disabled"))
  const error = await errorOf(fake.client().kick(kickOf()))
  expect(error).toEqual({ code: "disabled", status: 409, failed: [] })
  expect(fake.calls.length).toBe(1)
})

test("everyone, or a session without its person, needs the rooms", async () => {
  const fake = await FakeRelay.open()
  const relay = fake.client()
  for (const who of [["*"], ["session:s1"]]) {
    const error = await errorOf(relay.kick(kickOf({ who })))
    expect(error).toEqual({ code: "bad_request", status: 400, failed: [] })
  }
  await relay.kick(kickOf({ who: ["session:s1"], person: "user:ana" }))
})

test("many people go in batches, and one that fails does not hold up the others", async () => {
  const fake = await FakeRelay.open()
  const who = people(250)
  fake.next.push(() => refusal("bad_request"))
  const error = await errorOf(fake.client().kick(kickOf({ who })))
  expect(error).toEqual({ code: "bad_request", status: 400, failed: [] })
  const sent = fake.calls.map((c) => c.body.who as string[])
  expect(sent.map((s) => s.length).sort()).toEqual([100, 100, 50])
  expect(new Set(sent.flat())).toEqual(new Set(who))
})

test("if a batch got no list, the rooms of the others are not taken for all of them", async () => {
  const fake = await FakeRelay.open()
  // The first batch is refused, and the second goes on until it is refused with its rooms.
  fake.next.push(
    () => refusal("bad_request"),
    () => partial("test:a"),
    () => refusal("bad_request"),
  )
  const error = await errorOf(fake.client().kick(kickOf({ who: people(200) })))
  expect(fake.calls.at(-1)?.body.rooms).toEqual(["test:a"])
  expect(error).toEqual({ code: "bad_request", status: 400, failed: [] })
})

test("cut before there is a list, the empty list says to repeat the same call", async () => {
  const fake = await FakeRelay.open()
  const cut = new AbortController()
  fake.next.push(() => {
    cut.abort()
    return undefined
  })
  const error = await errorOf(fake.client().kick(kickOf(), cut))
  expect(error).toEqual({ code: "timeout", status: 0, failed: [] })
  expect(fake.calls.length).toBe(1)
})

test("cut with the list in hand, the rooms of the list come back", async () => {
  const fake = await FakeRelay.open()
  const cut = new AbortController()
  const [first, ...rest] = names(60)
  fake.next.push(
    () => partial(first ?? "", ...rest),
    () => {
      cut.abort()
      return undefined
    },
  )
  const error = await errorOf(fake.client().kick(kickOf(), cut))
  expect(error.code).toBe("timeout")
  expect(error.failed.length).toBeGreaterThan(0)
  // Every room was told or is in the list.
  const told = names(60).filter((name) =>
    fake.room(name).isKicked({ sub: "user:ana" }, 1),
  )
  expect(new Set([...told, ...error.failed])).toEqual(new Set(names(60)))
})
