import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { RelayClient, TicketError } from "../src/index.ts"
import type { RoomStatus } from "../src/status.ts"
import { Handle, type Openable, State } from "../src/store.ts"
import { FakeSocket } from "./fake-socket.ts"
import { clientOf, init, pass, setUp, tearDown, ticketing } from "./fixtures.ts"

interface View {
  status: RoomStatus
}

class FakeRoom extends State<View> implements Openable<View> {
  readonly calls: string[] = []
  constructor() {
    super({ status: { phase: "connecting" } })
  }
  get isStopped() {
    return this.get().status.phase === "closed"
  }
  open() {
    this.calls.push("open")
    this.is({ phase: "connecting" })
  }
  close() {
    this.calls.push("close")
  }
  is(status: RoomStatus) {
    this.set({ status })
  }
}

const handle = () => new Handle(new FakeRoom(), 3_000)

beforeEach(setUp)
afterEach(tearDown)

describe("what many places on the screen use", () => {
  test("the first to use it opens it, and the last to leave closes it after 3 s", async () => {
    const room = handle()
    expect(room.it.calls).toEqual([])
    const one = room.subscribe(() => {})
    const two = room.subscribe(() => {})
    one()
    one()
    await pass(10_000)
    expect(room.it.calls).toEqual(["open"])
    two()
    await pass(2_999)
    const back = room.subscribe(() => {})
    await pass(10_000)
    expect(room.it.calls).toEqual(["open"])
    back()
    await pass(3_000)
    expect(room.it.calls).toEqual(["open", "close"])
  })

  test("closing at once does not wait, and does not close again later", async () => {
    const room = handle()
    room.subscribe(() => {})()
    room.close()
    room.close()
    await pass(10_000)
    expect(room.it.calls).toEqual(["open", "close"])
  })
})

const LOST: RoomStatus = { phase: "closed", reason: "unauthenticated" }

/** A room that stopped for good with someone in it. */
function stopped() {
  const room = handle()
  const leave = room.subscribe(() => {})
  room.it.is(LOST)
  return { room, leave, calls: room.it.calls }
}

describe("what stopped for good", () => {
  test.each([
    ["during", 2_000],
    ["after", 4_000],
  ])("whoever arrives %s the wait reopens it", async (_, ms) => {
    const { room, leave, calls } = stopped()
    leave()
    await pass(ms)
    room.subscribe(() => {})
    expect(calls).toEqual(["open", "close", "open"])
    expect(room.get().status).toEqual({ phase: "connecting" })
  })

  test("whoever arrives where someone already is does not touch the room", () => {
    const { room, calls } = stopped()
    room.subscribe(() => {})
    expect(calls).toEqual(["open"])
  })

  test("trying again only reopens what is open and stopped", () => {
    const { room, calls } = stopped()
    room.retry()
    room.retry()
    expect(calls).toEqual(["open", "close", "open"])
    const idle = handle()
    idle.it.is(LOST)
    idle.retry()
    expect(idle.it.calls).toEqual([])
  })
})

describe("the client", () => {
  test("the same name is the same room, and asking for one opens nothing", async () => {
    const { client, ticket } = clientOf()
    const one = client.room("wiki:1")
    expect(client.room("wiki:1", { initialPresence: { x: 1 } })).toBe(one)
    expect(client.room("wiki:2")).not.toBe(one)
    await pass(10_000)
    expect(ticket).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  test("belongs to whom the ticket says, or to the `person` given, and with neither it is not created", () => {
    const ask = ticketing()
    const ticket = Object.assign(ticketing(), { person: "user:bia" })
    expect(new RelayClient({ ticket }).person).toBe("user:bia")
    const both = new RelayClient({ ticket, person: "user:ana" })
    expect(both.person).toBe("user:ana")
    expect(both.room("wiki:1").get().me.id).toBe("user:ana")
    expect(() => new RelayClient({ ticket: ask })).toThrow(
      "`person` is missing",
    )
  })

  test("closing closes them all at once, even one that someone still uses", async () => {
    const { client } = clientOf()
    client.room("wiki:1").subscribe(() => {})
    client.room("wiki:2").subscribe(() => {})()
    await pass(0)
    for (const ws of FakeSocket.all) ws.accept(init())
    client.close()
    expect(FakeSocket.all.map((ws) => ws.closedWith)).toEqual([1000, 1000])
    expect(vi.getTimerCount()).toBe(0)
  })

  test("trying again reopens only the rooms that stopped for good", async () => {
    const { client, ticket } = clientOf()
    const works = ticket.getMockImplementation()
    ticket.mockRejectedValue(new TicketError("unauthenticated"))
    const lost = client.room("wiki:1")
    lost.subscribe(() => {})
    await pass(0)
    if (works) ticket.mockImplementation(works)
    const live = client.room("wiki:2")
    live.subscribe(() => {})
    await pass(0)
    FakeSocket.current.accept(init())
    client.room("wiki:3")
    ticket.mockClear()
    const { retry } = client
    retry()
    retry()
    expect(lost.get().status).toEqual({ phase: "connecting" })
    await pass(0)
    expect(ticket.mock.calls.map(([ask]) => ask.room)).toEqual(["wiki:1"])
    FakeSocket.current.accept(init())
    expect(lost.get().status).toEqual({ phase: "live" })
    expect(FakeSocket.to("wiki:2").closedWith).toBeNull()
  })
})

test("the screen is only told what changed", () => {
  const state = new State({ a: 1, b: 1 })
  const heard = vi.fn()
  const before = state.get()
  const leave = state.subscribe(heard)
  state.set({ a: 1, b: 1 })
  expect(heard).not.toHaveBeenCalled()
  expect(state.get()).toBe(before)
  state.set({ a: 1, b: 2 })
  leave()
  state.set({ a: 1, b: 3 })
  expect(heard).toHaveBeenCalledTimes(1)
})
