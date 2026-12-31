// @vitest-environment jsdom
import { Close, type CloseCode, type Here } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type EventInfo,
  type Handle,
  postIn,
  type RelayIssue,
  type Room,
  TicketError,
} from "../src/index.ts"
import { FakeSocket } from "./fake-socket.ts"
import {
  clientOf,
  entered,
  here,
  init,
  message,
  pass,
  ROOM,
  setUp,
  tearDown,
} from "./fixtures.ts"

beforeEach(() => {
  localStorage.clear()
  setUp()
})
afterEach(tearDown)

const ws = () => FakeSocket.current
const both = () => [here("a1", "ana"), here("b1", "bruno")]

function listening(room: Room) {
  const issues: RelayIssue[] = []
  room.onIssue.add((issue) => issues.push(issue))
  return issues
}

describe("the state of the connection", () => {
  test("only the init makes it count", async () => {
    const { client, ticket } = clientOf()
    const handle = client.room(ROOM)
    handle.subscribe(() => {})
    expect(ticket.mock.calls[0]?.[0].room).toBe(ROOM)
    await pass(0)
    ws().open()
    expect(handle.get().status).toEqual({ phase: "connecting" })
    ws().say(init(both()))
    expect(handle.get()).toMatchObject({
      status: { phase: "live" },
      me: { id: "user:ana", name: "ana", level: "write" },
      others: [{ person: { id: "user:bruno" }, connection: { id: "b1" } }],
      people: [{ isMe: true }, { isMe: false }],
    })
  })

  test("opening does not notify the screen before something changes", async () => {
    const handle = clientOf().client.room(ROOM)
    const before = handle.get()
    const heard = vi.fn()
    handle.subscribe(heard)
    await pass(0)
    expect(handle.get()).toBe(before)
    expect(heard).not.toHaveBeenCalled()
  })

  test("a read-only person knows it from the init, not from the ticket", async () => {
    const { handle } = await entered({ level: "read" })
    expect(handle.get().status).toEqual({
      phase: "readonly",
      reason: "permission",
    })
  })

  test("once dropped, it says since when, and the tries do not change that", async () => {
    const { handle, heard, ticket } = await entered({ people: both() })
    ticket.mockRejectedValue(new Error("no network"))
    const since = Date.now()
    ws().hangUp(1006)
    const { status, others, people, me } = handle.get()
    const offline = { phase: "offline", since, code: null }
    expect(status).toEqual({ ...offline, isBrief: true })
    expect([others, people]).toEqual([[], []])
    expect(me).toMatchObject({ id: "user:ana", name: null, level: null })
    heard.mockClear()
    await pass(2_999)
    expect(ticket.mock.calls.length).toBeGreaterThan(2)
    expect(handle.get().status).toBe(status)
    expect(heard).not.toHaveBeenCalled()
  })

  test("offline, it says why the relay closed last time", async () => {
    const { handle } = await entered()
    const since = Date.now()
    ws().hangUp(Close.limited)
    const offline = { phase: "offline", since }
    expect(handle.get().status).toEqual({
      ...{ ...offline, code: "limited", isBrief: true },
    })
    await pass(6_000)
    ws().open()
    ws().hangUp(Close.unavailable)
    expect(handle.get().status).toEqual({
      ...{ ...offline, code: "unavailable", isBrief: false },
    })
  })

  test("with the relay misconfigured, it says so, and tries more and more slowly until someone fixes it", async () => {
    const { client, ticket } = clientOf()
    const handle = client.room(ROOM)
    handle.subscribe(() => {})
    await pass(0)
    const since = Date.now()
    const status = { phase: "offline", since, code: "misconfigured" }
    const waits: number[] = []
    for (let tries = 1; tries <= 7; tries++) {
      const from = Date.now()
      ws().open()
      ws().hangUp(Close.misconfigured, "CALLBACK_URL")
      while (ticket.mock.calls.length === tries) {
        expect(handle.get().status).toMatchObject(status)
        await pass(100)
      }
      waits.push(Date.now() - from)
    }
    expect(waits).toEqual([200, 400, 800, 1_600, 3_200, 5_000, 5_000])
    ws().accept(init())
    expect(handle.get().status).toEqual({ phase: "live" })
  })

  test("nobody sees a live and empty room in the middle of a drop", async () => {
    const { handle, room } = await entered({ people: both() })
    const seen: [string, number][] = []
    handle.subscribe(() => {
      const { status, people } = handle.get()
      seen.push([status.phase, people.length])
    })
    ws().hangUp(1006)
    await pass(200)
    ws().accept(init(both()))
    room.expel()
    expect(new Set(seen.map(String))).toEqual(
      new Set(["offline,0", "live,2", "closed,0"]),
    )
  })

  test("closing and opening again does not either: not live and empty, not offline", async () => {
    const { client, handle, room } = await entered({ people: both() })
    const seen: [string, number][] = []
    handle.subscribe(() => {
      const { status, people } = handle.get()
      seen.push([status.phase, people.length])
    })
    client.close()
    expect(seen).toEqual([["connecting", 0]])
    room.open()
    await pass(0)
    ws().hangUp(Close.forbidden)
    room.retry()
    expect(seen.slice(1).map(String)).toEqual(["closed,0", "connecting,0"])
    room.close()
  })

  test.each(["not_found", "unauthenticated", "conflict"] as const)(
    "%s from the API closes for good, and nobody else shows up",
    async (code) => {
      const { handle, room, ticket } = await entered({ people: both() })
      const issues = listening(room)
      ticket.mockRejectedValue(new TicketError(code))
      ws().hangUp(Close.kicked, "revoked")
      await pass(5_000)
      expect(handle.get()).toMatchObject({
        ...{ status: { phase: "closed", reason: code } },
        ...{ people: [], others: [], me: { name: null, level: null } },
      })
      expect(issues).toEqual([{ source: "room", code }])
    },
  )

  test.each(["bad_message", "forbidden", "too_big", "outdated"] as const)(
    "%s closes for good, without asking for another ticket, and only retry reopens",
    async (code) => {
      const { handle, room, ticket } = await entered()
      const issues = listening(room)
      ticket.mockClear()
      // The text from the room does not become a reason from the API.
      ws().hangUp(Close[code], "not_found")
      expect(handle.get().status).toEqual({ phase: "closed", reason: code })
      await pass(600_000)
      expect(ticket).not.toHaveBeenCalled()
      expect(issues).toEqual([{ source: "room", code }])
      room.retry()
      expect(handle.get().status).toEqual({ phase: "connecting" })
      room.retry()
      await pass(0)
      expect(ticket).toHaveBeenCalledTimes(1)
      ws().accept(init())
      expect(handle.get().status).toEqual({ phase: "live" })
    },
  )

  test("a ticket for another room opens nothing", async () => {
    const { client } = clientOf({
      ticket: async () => ({
        ticket: "t",
        url: "wss://relay.test",
        room: "wiki:other",
        level: "write",
      }),
    })
    client.room(ROOM).subscribe(() => {})
    await pass(5_000)
    expect(FakeSocket.all).toHaveLength(0)
  })

  test("the last one to leave closes the connection after the wait, and coming back starts over", async () => {
    const { handle, room, leave, ticket } = await entered({
      initialPresence: { block: null },
    })
    room.share({ block: "b1" })
    leave()
    await pass(2_999)
    expect(ws().closedWith).toBeNull()
    await pass(1)
    expect(ws().closedWith).toBe(1000)
    expect(vi.getTimerCount()).toBe(0)
    expect(handle.get()).toEqual({
      status: { phase: "connecting" },
      me: {
        id: "user:ana",
        name: null,
        level: null,
        presence: { block: null },
      },
      ...{ others: [], people: [], save: "saved" },
    })
    handle.subscribe(() => {})
    await pass(0)
    expect(ticket).toHaveBeenCalledTimes(2)
  })
})

describe("the drop, for whoever warns on the screen", () => {
  /** Everything that can be shown: the phase, with `!` once the drop deserves a warning. */
  const watching = (handle: Handle<Room>) => {
    const seen: string[] = []
    handle.subscribe(() => {
      const { status } = handle.get()
      const isLong = status.phase === "offline" && !status.isBrief
      seen.push(`${status.phase}${isLong ? "!" : ""}`)
    })
    return seen
  }

  test("it stops being brief at 3 s, only once, and coming back forgets it", async () => {
    const { handle, ticket } = await entered()
    const seen = watching(handle)
    const works = ticket.getMockImplementation()
    ticket.mockRejectedValue(new Error("no network"))
    ws().hangUp(1006)
    await pass(2_999)
    expect(seen).toEqual(["offline"])
    const { status } = handle.get()
    await pass(1)
    expect(seen).toEqual(["offline", "offline!"])
    expect(handle.get().status).toEqual({ ...status, isBrief: false })
    await pass(60_000)
    expect(seen).toHaveLength(2)
    if (works) ticket.mockImplementation(works)
    await pass(10_000)
    ws().accept(init())
    expect(seen).toEqual(["offline", "offline!", "live"])
  })

  test("a short drop does not become a warning, and the next one counts from zero", async () => {
    const { handle } = await entered()
    const seen = watching(handle)
    ws().hangUp(1006)
    await pass(2_000)
    ws().accept(init())
    await pass(10_000)
    ws().hangUp(1006)
    await pass(2_999)
    expect(seen).toEqual(["offline", "live", "offline"])
    await pass(1)
    expect(seen.at(-1)).toBe("offline!")
  })

  test("closed in the middle of the drop, it stays closed", async () => {
    const { handle, room, ticket } = await entered()
    const seen = watching(handle)
    ws().hangUp(1006)
    ticket.mockRejectedValue(new TicketError("not_found"))
    await pass(1_000)
    expect(seen).toEqual(["offline", "closed"])
    await pass(60_000)
    expect(seen).toHaveLength(2)
    room.retry()
    await pass(60_000)
    expect(seen).not.toContain("offline!")
  })

  test("leaving the room is not a drop", async () => {
    const { handle, room, leave } = await entered()
    const issues = listening(room)
    leave()
    await pass(60_000)
    expect(handle.get().status).toEqual({ phase: "connecting" })
    expect(issues).toEqual([])
  })
})

describe("what this tab shares", () => {
  const states = () =>
    ws()
      .frames("here")
      .map((f) => f.state)

  test("the initial one counts before entering, and goes with the entry", async () => {
    const initialPresence = { block: null, since: new Date(0) }
    const { client } = clientOf()
    const handle = client.room(ROOM, { initialPresence })
    const mine = { block: null, since: "1970-01-01T00:00:00.000Z" }
    expect(handle.get().me.presence).toEqual(mine)
    handle.subscribe(() => {})
    await pass(0)
    ws().accept(init())
    expect(states()).toEqual([mine])
    expect(handle.get().me).toMatchObject({ name: "ana", presence: mine })
  })

  test("coming back shares it again, once", async () => {
    const { room } = await entered()
    room.share({ screen: "kb" })
    await pass(80)
    ws().hangUp(1006)
    await pass(200)
    ws().accept(init([here("a2", "ana")]))
    await pass(1_000)
    expect(states()).toEqual([{ screen: "kb" }])
  })

  test("a thousand changes with a message in the middle: nothing is lost, and few frames go out", async () => {
    const { handle, room } = await entered()
    for (let i = 1; i <= 1_000; i++) {
      expect(room.share({ i })).toBe(true)
      expect(handle.get().me.presence).toEqual({ i })
      if (i === 500) postIn(room, "chat", { text: "hi" })
      if (i % 10 === 0) await pass(1)
    }
    ws().say({
      t: "conversation",
      conversation: "chat",
      messages: [],
      answering: [],
    })
    await pass(100)
    expect(ws().frames("post")).toHaveLength(1)
    expect(states().at(-1)).toEqual({ i: 1_000 })
    // 100 ms of loop, at a pace of one every 80 ms.
    expect(states().length).toBeLessThanOrEqual(4)
  })

  test("too big returns false, sends nothing and reports it", async () => {
    const { handle, room, leave } = await entered({
      initialPresence: { x: 1 },
    })
    const issues = listening(room)
    await pass(80)
    const before = handle.get()
    const { length } = ws().sent
    expect(room.share({ text: "a".repeat(4_000) })).toBe(false)
    await pass(1_000)
    expect(handle.get()).toBe(before)
    expect(ws().sent).toHaveLength(length)
    expect(issues).toEqual([{ source: "presence", code: "too_big" }])
    expect(ws().closedWith).toBeNull()
    leave()
  })

  test("an initial one that is too big stays out, and is reported", async () => {
    const { client } = clientOf()
    const initialPresence = { text: "a".repeat(4_000) }
    const handle = client.room(ROOM, { initialPresence })
    const issues = listening(handle.it)
    handle.subscribe(() => {})
    await pass(0)
    ws().accept(init())
    expect(issues).toEqual([{ source: "presence", code: "too_big" }])
    expect([handle.get().me.presence, states()]).toEqual([{}, []])
  })

  test("someone's cursor moving does not change the list of other connections", async () => {
    const { handle, heard } = await entered({ people: both() })
    const before = handle.get()
    heard.mockClear()
    for (let i = 0; i < 10; i++) {
      const cursor = { field: "body", i }
      const moved: Here = here("b1", "bruno", null, { cursor })
      ws().say({ t: "people", set: [moved], gone: [] })
    }
    expect(handle.get()).toBe(before)
    expect(heard).not.toHaveBeenCalled()
  })
})

describe("the events", () => {
  const hearing = (room: Room) => {
    const all: [unknown, EventInfo][] = []
    room.onEvent.add((event, info) => all.push([event, info]))
    return all
  }

  test("go to everyone, or only to the ones named", async () => {
    const { room } = await entered()
    expect(room.broadcast({ type: "tree" })).toBe(true)
    expect(room.broadcast("hi", { to: ["user:bruno", "agent:nina"] })).toBe(
      true,
    )
    expect(ws().frames("event")).toEqual([
      { t: "event", event: { type: "tree" } },
      { t: "event", event: "hi", to: ["user:bruno", "agent:nina"] },
    ])
  })

  test("arrive with who sent them, and say when it was the server", async () => {
    const { room } = await entered({ people: both() })
    const heard = hearing(room)
    ws().say({ t: "event", event: { type: "tree" }, from: "b1" })
    ws().say({ t: "event", event: 7, from: null })
    ws().say({ t: "event", event: 8, from: "already left" })
    const [, bruno] = room.get().people
    expect(bruno).toMatchObject({
      id: "user:bruno",
      connections: [{ id: "b1" }],
    })
    expect(heard).toEqual([
      [{ type: "tree" }, { from: bruno, isServer: false }],
      [7, { from: null, isServer: true }],
      [8, { from: null, isServer: false }],
    ])
  })

  test("false for a read-only person, sending nothing: the room would close the connection", async () => {
    const { room } = await entered({ level: "read" })
    expect(room.broadcast("hi")).toBe(false)
    expect(ws().frames("event")).toEqual([])
  })

  test("false without a connection, and it is not kept for later", async () => {
    const { client } = clientOf()
    const handle = client.room(ROOM)
    expect(handle.it.broadcast("closed")).toBe(false)
    handle.subscribe(() => {})
    expect(handle.it.broadcast("opening")).toBe(false)
    await pass(0)
    ws().accept(init())
    ws().hangUp(1006)
    expect(handle.it.broadcast("dropped")).toBe(false)
    await pass(200)
    ws().accept(init())
    await pass(1_000)
    expect(ws().frames("event")).toEqual([])
  })

  test.each([
    ["more than 8,000 characters", "a".repeat(7_999)],
    ["what does not become JSON", undefined],
    [
      "a loop",
      (() => {
        const loop: Record<string, unknown> = {}
        loop.self = loop
        return loop
      })(),
    ],
  ])("false with %s, and reports it", async (_, event) => {
    const { room } = await entered()
    const issues = listening(room)
    expect(room.broadcast("a".repeat(7_998))).toBe(true)
    expect(room.broadcast(event)).toBe(false)
    expect(ws().frames("event")).toHaveLength(1)
    expect(issues).toEqual([{ source: "event", code: "too_big" }])
  })

  test.each([
    ["nobody", []],
    ["an invalid name", ["ana"]],
    ["too many people", Array.from({ length: 101 }, (_, i) => `user:${i}`)],
  ])("false for %s, and says the list is not valid", async (_, to) => {
    const { room } = await entered()
    const issues = listening(room)
    expect(room.broadcast("hi", { to })).toBe(false)
    expect(ws().frames("event")).toEqual([])
    expect(issues).toEqual([{ source: "event", code: "malformed" }])
  })

  test("each entry is reported, the first one too: nobody told what happened before it", async () => {
    const { client } = clientOf()
    const handle = client.room(ROOM)
    const onEnter = vi.fn(() => handle.get().status.phase)
    handle.it.onEnter.add(onEnter)
    handle.subscribe(() => {})
    await pass(0)
    expect(onEnter).not.toHaveBeenCalled()
    ws().accept(init())
    ws().say({ t: "people", set: [], gone: [] })
    expect(onEnter).toHaveBeenCalledTimes(1)
    ws().hangUp(1006)
    await pass(200)
    expect(onEnter).toHaveBeenCalledTimes(1)
    ws().accept(init())
    expect(onEnter).toHaveBeenCalledTimes(2)
    expect(onEnter).toHaveReturnedWith("live")
  })

  test("one that throws does not silence the others, and one that left does not hear", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
    const { room } = await entered()
    const [good, gone] = [vi.fn(), vi.fn()]
    room.onEvent.add(() => {
      throw new Error("oops")
    })
    room.onEvent.add(gone)()
    room.onEvent.add(good)
    ws().say({ t: "event", event: 1, from: null })
    expect(good).toHaveBeenCalledTimes(1)
    expect(gone).not.toHaveBeenCalled()
    expect(quiet).toHaveBeenCalledTimes(1)
  })

  test("a frame the client does not know is ignored", async () => {
    const { handle, room } = await entered()
    const before = handle.get()
    const heard = hearing(room)
    ws().say({ t: "news", event: 1 })
    ws().say({ t: "news", conversation: "chat" })
    ws().say({
      t: "message",
      conversation: "one nobody opened",
      message: message(1),
    })
    expect(handle.get()).toBe(before)
    expect(heard).toEqual([])
  })
})

test("each passing close code lets the room come back by itself", async () => {
  const passing: CloseCode[] = [
    "bad_ticket",
    "kicked",
    "stale",
    "limited",
    "misconfigured",
    "unavailable",
  ]
  const { handle } = await entered()
  for (const code of passing) {
    ws().hangUp(Close[code])
    expect(handle.get().status).toMatchObject({ phase: "offline", code })
    await pass(15_000)
    ws().accept(init())
    expect(handle.get().status).toEqual({ phase: "live" })
  }
})
