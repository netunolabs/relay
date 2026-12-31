import { afterEach, describe, expect, test, vi } from "vitest"
import { errorOf, FakeRelay, hurried, refusal, tick } from "./fake-relay.ts"

const names = (count: number) =>
  Array.from({ length: count }, (_, i) => `wiki:acme:${i}`)
const kickOf = (rooms: string[]) => ({
  ...{ who: ["user:ana"], rooms, at: Date.now() },
})
const partial = (...failed: string[]) => refusal("incomplete", { failed })

afterEach(() => void vi.useRealTimers())

test("retries only the rooms that were missed, with the same time", async () => {
  const fake = await FakeRelay.open()
  const kick = kickOf(["test:a", "test:b"])
  fake.next.push(
    () => undefined,
    () => partial("test:b"),
  )
  await fake.client().kick(kick)
  expect(fake.calls.map((c) => c.body)).toEqual([
    ...[kick, kick],
    { ...kick, rooms: ["test:b"] },
  ])
})

test("without the list of missed rooms, repeats all that were left", async () => {
  const fake = await FakeRelay.open()
  const kick = kickOf(["test:a", "test:b", "test:c"])
  fake.next.push(
    () => partial("test:b", "test:c"),
    () => ({ status: 502, body: "<html></html>" }),
    () => partial("test:c"),
  )
  await fake.client().kick(kick)
  const rooms = fake.calls.map((c) => (c.body.rooms as string[]).join())
  expect(rooms).toEqual([
    "test:a,test:b,test:c",
    ...["test:b,test:c", "test:b,test:c"],
    "test:c",
  ])
})

test("gives up after eight times, and says which were missed", async () => {
  const fake = await FakeRelay.open()
  fake.next.push(...Array(8).fill(() => partial("test:b")))
  const kick = kickOf(["test:a", "test:b"])
  const error = await hurried(() => errorOf(fake.client().kick(kick)))
  expect(error).toEqual({
    ...{ code: "incomplete", status: 502, failed: ["test:b"] },
  })
  expect(fake.calls.length).toBe(8)
})

test("a final refusal is not repeated, and no room counts as told", async () => {
  const fake = await FakeRelay.open()
  const kick = { ...kickOf(["test:a"]), who: ["ana"] }
  const error = await errorOf(fake.client().kick(kick))
  const want = { code: "bad_request", status: 400, failed: ["test:a"] }
  expect(error).toEqual(want)
  expect(fake.calls.length).toBe(1)
})

test("many rooms go in batches, each one once", async () => {
  const fake = await FakeRelay.open()
  const rooms = names(260)
  await fake.client().kick(kickOf([...rooms, ...rooms.slice(0, 5)]))
  const sent = fake.calls.map((c) => c.body.rooms as string[])
  const sizes = sent.map((s) => s.length).sort((x, y) => y - x)
  expect(sizes).toEqual([...Array(10).fill(25), 10])
  expect(new Set(sent.flat())).toEqual(new Set(rooms))
})

test("many people too: all of them leave, and a missed room appears only once", async () => {
  const fake = await FakeRelay.open()
  const who = Array.from({ length: 250 }, (_, i) => `user:p${i}`)
  await fake.client().kick({ ...kickOf(["test:a"]), who: [...who, ...who] })
  const sent = fake.calls.map((c) => c.body.who as string[])
  expect(sent.map((s) => s.length).sort()).toEqual([100, 100, 50])
  expect(new Set(sent.flat())).toEqual(new Set(who))

  fake.next.push(...Array(3).fill(() => refusal("bad_request")))
  const again = fake.client().kick({ ...kickOf(["test:a"]), who })
  expect((await errorOf(again)).failed).toEqual(["test:a"])
})

test("a batch that fails does not hold up the others", async () => {
  const fake = await FakeRelay.open()
  fake.next.push(() => refusal("bad_request"))
  const rooms = names(30)
  const error = await errorOf(fake.client().kick(kickOf(rooms)))
  expect(error.failed.length).toBeLessThan(30)
  const reached = rooms.filter((r) =>
    fake.room(r).isKicked({ sub: "user:ana" }, 1),
  )
  expect(new Set([...reached, ...error.failed])).toEqual(new Set(rooms))
  expect(reached.length + error.failed.length).toBe(30)
})

test("an invalid name does not hold up the other rooms, and comes back in `failed`", async () => {
  const fake = await FakeRelay.open()
  const rooms = ["wiki:acme:1", "old name", "wiki:acme:2"]
  const error = await errorOf(fake.client().kick(kickOf(rooms)))
  expect(error).toEqual({
    ...{ code: "bad_request", status: 400, failed: ["old name"] },
  })
  expect(fake.calls.map((c) => c.body.rooms)).toEqual([
    ["wiki:acme:1", "wiki:acme:2"],
  ])
})

test("with no rooms at all, there is nothing to do", async () => {
  const fake = await FakeRelay.open()
  await fake.client().kick(kickOf([]))
  expect(fake.calls).toEqual([])
})

describe("a caller with a time limit", () => {
  test("a call that hangs ends with the signal, and its rooms come back in `failed`", async () => {
    const fake = await FakeRelay.open()
    const cut = new AbortController()
    const kick = kickOf(["test:a", "test:b"])
    fake.next.push(() => {
      cut.abort()
      return partial("test:b")
    })
    const error = await errorOf(fake.client().kick(kick, cut))
    const want = { code: "timeout", status: 0, failed: ["test:a", "test:b"] }
    expect(error).toEqual(want)
    expect(fake.calls.length).toBe(1)

    // The next run goes on with the ones it missed, and the same time.
    await fake.client().kick({ ...kick, rooms: error.failed })
    expect(fake.calls.at(-1)?.body).toEqual(kick)
  })

  test("the signal ends the pause between two tries, and keeps what was left", async () => {
    const fake = await FakeRelay.open()
    fake.next.push(...Array(8).fill(() => partial("test:b")))
    const cut = new AbortController()
    const heard = vi.spyOn(cut.signal, "addEventListener")
    const kick = kickOf(["test:a", "test:b"])
    // This clock stands still: only the signal can end the pause.
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const failure = errorOf(fake.client().kick(kick, cut))
    while (!heard.mock.calls.length) await tick()
    cut.abort()
    const want = { code: "timeout", status: 0, failed: ["test:b"] }
    expect(await failure).toEqual(want)
    expect(fake.calls.length).toBe(1)
  })

  test("the batches that did not leave in time come back too", async () => {
    const fake = await FakeRelay.open()
    const signal = AbortSignal.abort()
    const rooms = names(300)
    const error = await errorOf(fake.client().kick(kickOf(rooms), { signal }))
    expect(new Set(error.failed)).toEqual(new Set(rooms))
    expect(error.failed.length).toBe(300)
    expect(fake.calls).toEqual([])
  })

  test("a signal that never fires changes nothing, and nobody is left listening to it", async () => {
    const fake = await FakeRelay.open()
    const { signal } = new AbortController()
    const heard = vi.spyOn(signal, "addEventListener")
    const left = vi.spyOn(signal, "removeEventListener")
    fake.next.push(() => partial("test:b"))
    await fake.client().kick(kickOf(["test:a", "test:b"]), { signal })
    expect(fake.calls.length).toBe(2)
    expect(heard).toHaveBeenCalled()
    expect(left).toHaveBeenCalledTimes(heard.mock.calls.length)
  })
})
