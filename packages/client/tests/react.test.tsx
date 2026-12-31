// @vitest-environment jsdom
import { Close, type Here } from "@netunolabs/relay-contract"
import { act, cleanup, render, renderHook } from "@testing-library/react"
import { type ReactNode, StrictMode, useEffect } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { postIn, TicketError, type TicketSource } from "../src/index.ts"
import {
  type AppPerson,
  RelayProvider,
  type RelayProviderProps,
  RelayRoom,
  type RelayRoomProps,
  useAway,
  useConversation,
  useMe,
  usePeople,
  usePresence,
  useRelayClient,
  useRoom,
  useRoomEvent,
  useRoomIssue,
  useRoomStatus,
  useSaveStatus,
} from "../src/react/index.ts"
import { FakeSocket } from "./fake-socket.ts"
import {
  clientOf,
  here,
  init,
  message,
  pass,
  ROOM,
  setUp,
  tearDown,
  ticketing,
} from "./fixtures.ts"

beforeEach(() => {
  setUp()
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  tearDown()
})

const settle = (ms = 0) => act(() => pass(ms))
const to = (room = ROOM) => FakeSocket.to(room)
const accept = (...args: Parameters<typeof init>) =>
  act(() => to().accept(init(...args)))
const say = (frame: object, room = ROOM) => act(() => to(room).say(frame))
const enters = (conversation: string, messages: object[] = []) =>
  say({ t: "conversation", conversation, messages, answering: [] })

interface Props {
  ticket?: TicketSource
  person?: string
  room?: Partial<Omit<RelayRoomProps, "children">>
  provider?: Partial<RelayProviderProps>
}

function app({ ticket = ticketing(), person, room, provider }: Props = {}) {
  return (children: ReactNode) => (
    <StrictMode>
      <RelayProvider
        person={person ?? "user:ana"}
        ticket={ticket}
        {...provider}
      >
        <RelayRoom id={ROOM} {...room}>
          {children}
        </RelayRoom>
      </RelayProvider>
    </StrictMode>
  )
}

/** A hook inside the room, already connected. */
async function inRoom<T>(
  use: () => T,
  props: Props = {},
  ...args: Parameters<typeof init>
) {
  const wrap = app(props)
  const view = renderHook(use, {
    wrapper: ({ children }) => wrap(children),
  })
  await settle()
  accept(...args)
  return { ...view, value: () => view.result.current }
}

const both = () => [here("a1", "ana"), here("b1", "bruno", { x: 1 })]

function Status({ onDraw = () => {} }: { onDraw?: () => void }) {
  onDraw()
  return <p>{useRoomStatus().phase}</p>
}

function People({ onDraw = () => {} }: { onDraw?: () => void }) {
  onDraw()
  return <p>{usePeople().map((p) => p.name)}</p>
}

const Who = () => useMe((me) => me.id)

function Chat({ conversation }: { conversation: string }) {
  const { messages, outgoing, isLoading, post } = useConversation(conversation)
  return (
    <button type="button" onClick={() => post({ text: "hi" })}>
      {isLoading ? "loading" : "open"} {messages.map((m) => m.id).join()}{" "}
      {outgoing.length}
    </button>
  )
}

function Tree({ tag, calls }: { tag: string; calls: unknown[] }) {
  useRoomEvent(
    (event, { from, isServer }) =>
      calls.push([tag, event, from?.name, isServer]),
    { onEnter: () => calls.push([tag, "entered"]) },
  )
  return null
}

function Toaster({ failed }: { failed: () => void }) {
  useRoomIssue(failed)
  return null
}

describe("the providers", () => {
  test("in strict mode, many components spend one ticket and one connection", async () => {
    const ticket = ticketing()
    const view = render(
      app({ ticket })(
        <>
          <Status />
          <People />
          <Chat conversation="one" />
          <Chat conversation="one" />
          <Chat conversation="two" />
        </>,
      ),
    )
    await settle()
    expect(ticket.mock.calls.map(([ask]) => ask.room)).toEqual([ROOM])
    expect(FakeSocket.all).toHaveLength(1)
    expect(to().query.getAll("conversation").sort()).toEqual(["one", "two"])
    accept()
    enters("one", [message(1)])
    enters("two")
    await settle(60_000)
    expect(to().frames("open")).toEqual([])
    expect(to().frames("close")).toEqual([])
    expect(ticket).toHaveBeenCalledTimes(1)
    view.unmount()
    await settle(2_999)
    expect(to().closedWith).toBeNull()
    await settle(10_000)
    expect(to().closedWith).toBe(1000)
    await settle(60_000)
    expect(ticket).toHaveBeenCalledTimes(1)
  })

  test("the room opens by itself, with no hook, and closes 3 s after leaving", async () => {
    const ticket = ticketing()
    const view = render(app({ ticket })("hi"))
    await settle()
    accept()
    view.unmount()
    await settle(2_999)
    expect(to().closedWith).toBeNull()
    await settle(1)
    expect(to().closedWith).toBe(1000)
    expect(ticket).toHaveBeenCalledTimes(1)
  })

  test("changing the id changes the room, and the previous one closes after the wait", async () => {
    const at = (id: string) =>
      app({ ticket, room: { id } })(
        <>
          <Status />
          <Chat conversation="chat" />
        </>,
      )
    const ticket = ticketing()
    const { rerender, container } = render(at("wiki:1"))
    await settle()
    act(() => to("wiki:1").accept(init()))
    say(
      {
        t: "conversation",
        conversation: "chat",
        messages: [message(1)],
        answering: [],
      },
      "wiki:1",
    )
    expect(container.textContent).toBe("liveopen m1 0")
    rerender(at("wiki:2"))
    expect(container.textContent).toBe("connectingloading  0")
    await settle()
    act(() => to("wiki:2").accept(init()))
    expect(container.textContent).toBe("liveloading  0")
    expect(to("wiki:1").closedWith).toBeNull()
    // What still reaches the previous room does not show in this one.
    say({ t: "message", conversation: "chat", message: message(2) }, "wiki:1")
    expect(container.textContent).toBe("liveloading  0")
    await settle(6_000)
    expect(to("wiki:1").closedWith).toBe(1000)
    expect(to("wiki:2").closedWith).toBeNull()
    expect(ticket).toHaveBeenCalledTimes(2)
  })

  test("going back to the previous id within the wait does not open another connection", async () => {
    const ticket = ticketing()
    const at = (id: string) => app({ ticket, room: { id } })(<Status />)
    const { rerender, container } = render(at("wiki:1"))
    await settle()
    act(() => to("wiki:1").accept(init()))
    rerender(at("wiki:2"))
    await settle(2_000)
    rerender(at("wiki:1"))
    expect(container.textContent).toBe("live")
    await settle(10_000)
    expect(ticket.mock.calls.map(([ask]) => ask.room)).toEqual([
      "wiki:1",
      "wiki:2",
    ])
    expect(to("wiki:1").closedWith).toBeNull()
    expect(to("wiki:2").closedWith).toBe(1000)
  })

  test("a new ticket function rebuilds nothing, and is the one used on coming back", async () => {
    const [first, second] = [ticketing(), ticketing()]
    const { rerender } = render(app({ ticket: first })("hi"))
    await settle()
    accept()
    rerender(app({ ticket: second })("hi"))
    await settle()
    expect(FakeSocket.all).toHaveLength(1)
    act(() => to().hangUp(1006))
    await settle(200)
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1])
  })

  test("another person closes at once what was open, and does not see what belonged to the first", async () => {
    const ticket = ticketing()
    const chat = <Chat conversation="chat" />
    const { rerender, container } = render(app({ ticket })(chat))
    await settle()
    accept()
    enters("chat", [message(1)])
    const old = to()
    rerender(app({ ticket, person: "user:bruno" })(chat))
    expect(old.closedWith).toBe(1000)
    expect(container.textContent).toBe("loading  0")
    await settle()
    expect(FakeSocket.all).toHaveLength(2)
  })

  test("signing in again reopens what stopped, without a reload", async () => {
    const ticket = ticketing()
    const works = ticket.getMockImplementation() as TicketSource
    ticket.mockRejectedValue(new TicketError("unauthenticated"))
    const wrap = app({ ticket })
    const { result } = renderHook(
      () => ({ client: useRelayClient(), status: useRoomStatus() }),
      { wrapper: ({ children }) => wrap(children) },
    )
    await settle()
    expect(result.current.status).toEqual({
      phase: "closed",
      reason: "unauthenticated",
    })
    ticket.mockImplementation(works)
    await settle(120_000)
    expect(result.current.status.phase).toBe("closed")
    act(() => result.current.client.retry())
    await settle()
    accept()
    expect(result.current.status).toEqual({ phase: "live" })
  })

  test.each([
    ["in this tab", true],
    ["in another tab", false],
  ])(
    "signing out %s and signing in again opens the room again, with another client",
    async (_, isHere) => {
      const ticket = ticketing()
      const use = () => ({ client: useRelayClient(), status: useRoomStatus() })
      const { result } = await inRoom(use, { ticket })
      const { client } = result.current
      const other = clientOf({ ticket }).client
      await act(() => (isHere ? client : other).signOut())
      await settle()
      const out = { phase: "closed", reason: "signed_out" }
      expect(result.current.status).toEqual(out)
      act(() => client.retry())
      await settle()
      accept()
      expect(result.current.status.phase).toBe("live")
      expect(result.current.client).not.toBe(client)
      expect(ticket).toHaveBeenCalledTimes(2)
    },
  )

  test("without a `person`, what the ticket brings counts, and another ticket is another person", async () => {
    const as = (person: string) => Object.assign(ticketing(), { person })
    const at = (ticket: TicketSource) => (
      <RelayProvider ticket={ticket}>
        <RelayRoom id={ROOM}>
          <Who />
        </RelayRoom>
      </RelayProvider>
    )
    const { rerender, container } = render(at(as("user:ana")))
    await settle()
    const first = to()
    rerender(at(as("user:ana")))
    expect([container.textContent, first.closedWith]).toEqual([
      "user:ana",
      null,
    ])
    rerender(at(as("user:bruno")))
    expect([container.textContent, first.closedWith]).toEqual([
      "user:bruno",
      1000,
    ])
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(() => render(at(ticketing()))).toThrow("`person`")
  })

  test("without them, a hook says what is missing", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(() => renderHook(() => useRelayClient())).toThrow("RelayProvider")
    expect(() => renderHook(() => useRoomStatus())).toThrow("RelayRoom")
  })
})

/** A hook in the room, with how many times it rendered since the last count. */
async function drawing<T>(use: () => T, people = both()) {
  const draw = vi.fn()
  const { value } = await inRoom(
    () => {
      // In an effect: strict mode calls the function twice on each render.
      useEffect(() => void draw())
      return use()
    },
    {},
    people,
  )
  const draws = () => {
    const { length } = draw.mock.calls
    draw.mockClear()
    return length
  }
  draws()
  return { value, draws }
}

const moves = (...set: Here[]) => say({ t: "people", set, gone: [] })

describe("who is here", () => {
  test("each hook only re-renders when what it reads changes", async () => {
    const draws = { status: 0, people: 0 }
    const view = render(
      app()(
        <>
          <Status onDraw={() => draws.status++} />
          <People onDraw={() => draws.people++} />
        </>,
      ),
    )
    await settle()
    accept()
    expect(view.container.textContent).toBe("liveana")
    const before = { ...draws }
    say({ t: "people", set: [], gone: ["x"] })
    expect(draws).toEqual(before)
    moves(here("b1", "bruno"))
    expect(view.container.textContent).toBe("liveanabruno")
    expect(draws.status).toBe(before.status)
  })

  test("this tab in one hook, and everyone, with it, in the other", async () => {
    const { value } = await inRoom(
      () => ({ me: useMe(), people: usePeople() }),
      {},
      [here("a1", "ana"), here("a2", "ana"), here("b1", "bruno", { x: 1 })],
    )
    const ana = { id: "user:ana", name: "ana", level: "write", presence: {} }
    expect(value().me).toEqual(ana)
    expect(value().people).toMatchObject([
      { isMe: true, connections: [{ id: "a1" }, { id: "a2" }] },
      { isMe: false, connections: [{ id: "b1" }] },
    ])
    act(() => to().hangUp(1006))
    expect(value()).toEqual({
      me: { ...ana, name: null, level: null },
      people: [],
    })
  })

  test("a doc cursor that moves does not re-render whoever shows the people", async () => {
    const { value, draws } = await drawing(() => usePeople())
    const before = value()
    for (let i = 0; i < 5; i++)
      moves(here("b1", "bruno", { x: 1 }, { cursor: { field: "body", i } }))
    expect(draws()).toBe(0)
    expect(value()).toBe(before)
  })

  test("with a selector, it only re-renders when what it returns changes", async () => {
    // Written on each render, and it returns a new list each time.
    const { value, draws } = await drawing(() =>
      usePeople((people) =>
        people
          .filter((p) => p.connections.some((c) => c.presence.x === 1))
          .map((p) => p.name),
      ),
    )
    expect(value()).toEqual(["bruno"])
    const before = value()
    moves(here("c1", "carla", { x: 2 }))
    moves(here("b1", "bruno", { x: 1, y: 9 }))
    expect(draws()).toBe(0)
    expect(value()).toBe(before)
    moves(here("c1", "carla", { x: 1 }))
    expect(value()).toEqual(["bruno", "carla"])
    expect(draws()).toBe(1)
  })

  test.each<[string, (ids: string[]) => unknown, unknown]>([
    ["a Set", (ids) => new Set(ids), new Set(["user:ana", "user:carla"])],
    [
      "an object with one key per person",
      (ids) => Object.fromEntries(ids.map((id) => [id, undefined])),
      { "user:ana": undefined, "user:carla": undefined },
    ],
  ])(
    "a selector that returns %s follows who enters and leaves",
    async (_, made, after) => {
      const { value } = await inRoom(
        () => usePeople((people) => made(people.map((p) => p.id))),
        {},
        both(),
      )
      say({ t: "people", set: [here("c1", "carla")], gone: ["b1"] })
      expect(value()).toStrictEqual(after)
    },
  )

  test("a selector that changes with the component counts in the same render", async () => {
    const wrap = app()
    const { result, rerender } = renderHook(
      ({ name }) =>
        usePeople((people: readonly AppPerson[]) =>
          people.some((p) => p.name === name),
        ),
      {
        initialProps: { name: "bruno" },
        wrapper: ({ children }) => wrap(children),
      },
    )
    await settle()
    accept(both())
    expect(result.current).toBe(true)
    rerender({ name: "carla" })
    expect(result.current).toBe(false)
  })
})

describe("what other connections share under a key", () => {
  const at = (x: number) => ({ x, y: 0 })
  const all = () => [
    here("a1", "ana", { cursor: at(0) }),
    here("b1", "bruno", { cursor: at(1), block: "b" }),
    here("c1", "carla", { cursor: at(2) }),
  ]

  test("one item per connection, with whose it is, without this one and without the empty ones", async () => {
    const { value } = await drawing(
      () => usePresence("cursor"),
      [
        ...all(),
        here("a2", "ana", { cursor: at(3) }),
        here("d1", "davi", { cursor: null }),
        here("e1", "eva"),
      ],
    )
    const who = (name: string, isMe = false) => ({
      ...{ id: `user:${name}`, name, isMe },
    })
    expect(value()).toEqual([
      { id: "b1", person: who("bruno"), value: at(1) },
      { id: "c1", person: who("carla"), value: at(2) },
      { id: "a2", person: who("ana", true), value: at(3) },
    ])
  })

  test("false, zero and an empty text are not empty", async () => {
    const { value } = await drawing(
      () => usePresence("v"),
      [
        here("a1", "ana"),
        ...["", 0, false].map((v, i) => here(`c${i}`, `p${i}`, { v })),
      ],
    )
    expect(value().map((one) => one.value)).toEqual(["", 0, false])
  })

  test("one moving cursor does not replace the objects of the others", async () => {
    const { value, draws } = await drawing(() => usePresence("cursor"), all())
    const [bruno, carla] = value()
    moves(here("b1", "bruno", { cursor: at(9), block: "b" }))
    const [moved, still] = value()
    expect(moved).toMatchObject({ id: "b1", value: at(9) })
    expect(moved).not.toBe(bruno)
    expect(still).toBe(carla)
    expect(draws()).toBe(1)
  })

  test("and does not re-render whoever reads another key", async () => {
    const { value, draws } = await drawing(() => usePresence("block"), all())
    const before = value()
    expect(before).toMatchObject([{ id: "b1", value: "b" }])
    for (let x = 0; x < 20; x++) {
      moves(here("b1", "bruno", { cursor: at(x), block: "b" }))
      moves(here("c1", "carla", { cursor: at(x) }))
    }
    expect(draws()).toBe(0)
    expect(value()).toBe(before)
  })

  test("what this tab shares does not re-render it", async () => {
    const { value, draws } = await drawing(() => ({
      cursors: usePresence("cursor"),
      share: useRoom().share,
    }))
    act(() => {
      value().share({ cursor: at(5) })
    })
    expect(value().cursors).toEqual([])
    expect(draws()).toBe(0)
  })

  test("whoever leaves, or empties the key, goes away, and a new name shows at once", async () => {
    const { value } = await drawing(() => usePresence("cursor"), all())
    moves(here("b1", "bruno", { cursor: null }))
    expect(value().map(({ id }) => id)).toEqual(["c1"])
    moves({ ...here("c1", "carla", { cursor: at(2) }), name: "Carla Dias" })
    expect(value()[0]?.person.name).toBe("Carla Dias")
    say({ t: "people", set: [], gone: ["c1"] })
    expect(value()).toEqual([])
  })

  test("a key that changes with the component counts in the same render", async () => {
    const wrap = app()
    const { result, rerender } = renderHook(({ key }) => usePresence(key), {
      initialProps: { key: "cursor" },
      wrapper: ({ children }) => wrap(children),
    })
    await settle()
    accept(all())
    expect(result.current.map((one) => one.value)).toEqual([at(1), at(2)])
    rerender({ key: "block" })
    expect(result.current.map((one) => one.value)).toEqual(["b"])
  })
})

describe("the connection", () => {
  test("a drop changes the screen when it happens and when it stops being brief, and nothing else", async () => {
    const { value, draws } = await drawing(() => useRoomStatus())
    act(() => to().hangUp(1006))
    expect(value()).toMatchObject({ phase: "offline", isBrief: true })
    expect(draws()).toBe(1)
    await settle(2_999)
    expect(draws()).toBe(0)
    await settle(1)
    expect(value()).toMatchObject({ phase: "offline", isBrief: false })
    expect(draws()).toBe(1)
    await settle(60_000)
    expect(draws()).toBe(0)
  })

  test("whoever only wants the phase does not re-render when the drop stops being brief", async () => {
    const { value, draws } = await drawing(() =>
      useRoomStatus(({ phase }) => phase),
    )
    act(() => to().hangUp(1006))
    draws()
    await settle(5_000)
    expect([value(), draws()]).toEqual(["offline", 0])
  })
})

describe("what this tab shares", () => {
  test("the initial one counts from the first render, and a change shows at once", async () => {
    const seen: unknown[] = []
    const { value } = await inRoom(
      () => {
        const me = useMe()
        seen.push(me.presence.block)
        return { me, share: useRoom().share }
      },
      { room: { initialPresence: { block: null, tool: "pen" } } },
    )
    expect(new Set(seen)).toEqual(new Set([null]))
    const { share } = value()
    let isIn = false
    act(() => {
      isIn = share({ block: "b1" })
    })
    expect(isIn).toBe(true)
    expect(value().share).toBe(share)
    expect(value().me.presence).toEqual({ block: "b1", tool: "pen" })
    act(() => {
      isIn = share({ block: "b".repeat(4_000) })
    })
    expect(isIn).toBe(false)
    expect(value().me.presence.block).toBe("b1")
    await settle(1_000)
    expect(
      to()
        .frames("here")
        .map((f) => f.state),
    ).toEqual([
      { block: null, tool: "pen" },
      { block: "b1", tool: "pen" },
    ])
  })

  test("with a selector, whoever reads one key does not re-render when another changes", async () => {
    const { value, draws } = await drawing(() => ({
      block: useMe((me) => me.presence.block),
      share: useRoom().share,
    }))
    const move = (patch: object) =>
      act(() => {
        value().share(patch)
      })
    move({ cursor: 1 })
    move({ cursor: 2 })
    expect(draws()).toBe(0)
    move({ block: "b1" })
    expect([value().block, draws()]).toEqual(["b1", 1])
  })
})

describe("the events", () => {
  test("call the current function, without listening again on each render", async () => {
    const calls: unknown[] = []
    const wrap = app()
    const { rerender, unmount } = render(wrap(<Tree tag="one" calls={calls} />))
    await settle()
    expect(calls).toEqual([])
    accept(both())
    expect(calls).toEqual([["one", "entered"]])
    rerender(wrap(<Tree tag="two" calls={calls} />))
    say({ t: "event", event: 1, from: "b1" })
    say({ t: "event", event: 2, from: null })
    act(() => to().hangUp(1006))
    await settle(200)
    accept()
    expect(calls.slice(1)).toEqual([
      ["two", 1, "bruno", false],
      ["two", 2, undefined, true],
      ["two", "entered"],
    ])
    unmount()
    say({ t: "event", event: 3, from: null })
    expect(calls).toHaveLength(4)
  })

  test("sending says whether it was sent, and the function never changes", async () => {
    const { value, rerender } = await inRoom(() => useRoom().broadcast)
    const send = value()
    expect(send({ type: "tree" }, { to: ["user:bruno"] })).toBe(true)
    rerender()
    expect(value()).toBe(send)
    act(() => to().hangUp(1006))
    expect(send({ type: "tree" })).toBe(false)
  })

  test("what went wrong reaches whoever listens, wherever they are", async () => {
    const failed = vi.fn()
    localStorage.setItem(
      `realtime1:user%3Aana:${encodeURIComponent(ROOM)}:post:chat:old`,
      JSON.stringify({ id: "old", parts: [{ type: "text", text: "a" }] }),
    )
    const initialPresence = { text: "a".repeat(4_000) }
    render(
      app({ room: { initialPresence } })(
        <>
          <Toaster failed={failed} />
          <Chat conversation="chat" />
        </>,
      ),
    )
    await settle()
    accept()
    enters("chat")
    expect(failed.mock.calls.flat()).toEqual([
      { source: "presence", code: "too_big" },
      { source: "message", conversation: "chat", id: "old", code: "expired" },
    ])
    // A drop that comes back by itself is not something to report here: the status shows it.
    act(() => to().hangUp(Close.unavailable))
    await settle(5_000)
    expect(failed).toHaveBeenCalledTimes(2)
    act(() => to().open())
    act(() => to().hangUp(Close.outdated))
    expect(failed).toHaveBeenLastCalledWith({
      source: "room",
      code: "outdated",
    })
  })
})

describe("the conversation", () => {
  test("two places on the screen see the same, and what one sends the other sees", async () => {
    const view = render(
      app()(
        <>
          <Chat conversation="chat" />
          <Chat conversation="chat" />
        </>,
      ),
    )
    await settle()
    accept()
    enters("chat", [message(1)])
    const [one, two] = view.getAllByRole("button")
    act(() => one?.click())
    expect(two?.textContent).toBe("open m1 1")
    expect(to().frames("post")).toHaveLength(1)
  })

  test("changing conversation does not change the connection, and closes the previous one after the wait", async () => {
    const wrap = app()
    const { rerender, container } = render(wrap(<Chat conversation="one" />))
    await settle()
    accept()
    enters("one", [message(1)])
    rerender(wrap(<Chat conversation="two" />))
    expect(container.textContent).toBe("loading  0")
    enters("two")
    expect(container.textContent).toBe("open  0")
    expect(to().frames("close")).toEqual([])
    await settle(3_000)
    expect(to().frames("close")).toEqual([
      { t: "close", block: "conversation:one" },
    ])
    expect([to().closedWith, FakeSocket.all.length]).toEqual([null, 1])
  })

  test("the functions never change", async () => {
    const { value, rerender } = await inRoom(() => useConversation("chat"))
    const actsOf = (open: ReturnType<typeof value>) =>
      Object.values(open).filter((v) => typeof v === "function")
    const before = value()
    expect(actsOf(before)).toHaveLength(7)
    enters("chat", [message(1)])
    rerender()
    expect(value().messages).toHaveLength(1)
    expect(value()).toMatchObject({ isLoading: false, error: null })
    expect(value()).not.toBe(before)
    for (const [i, act] of actsOf(value()).entries())
      expect(act).toBe(actsOf(before)[i])
  })

  test("whoever only takes `post` does not re-render with a new message", async () => {
    const { value, draws } = await drawing(() =>
      useConversation("chat", ({ post }) => post),
    )
    const post = value()
    enters("chat", [message(1)])
    for (let seq = 2; seq < 10; seq++)
      say({ t: "message", conversation: "chat", message: message(seq) })
    act(() => {
      post({ text: "hi" })
    })
    expect(draws()).toBe(0)
    expect(value()).toBe(post)
    expect(to().frames("post")).toHaveLength(1)
  })

  test("whoever only counts the messages does not re-render while an agent writes", async () => {
    const { value, draws } = await drawing(() =>
      useConversation("chat", ({ messages }) => messages.length),
    )
    enters("chat", [message(1)])
    expect([value(), draws()]).toEqual([1, 1])
    const turn = {
      ...{ id: "r1", actor: "agent:nina", by: "user:ana", at: 0, v: 0 },
      parts: [],
    }
    say({ t: "answering", conversation: "chat", turn })
    expect(draws()).toBe(0)
  })

  test("an agent's queue reaches the screen, and the message does not change", async () => {
    const { value } = await inRoom(() => useConversation("chat"))
    enters("chat", [message(1)])
    const { messages, waiting } = value()
    expect(waiting).toEqual([])
    const all = [{ id: "m1", agent: "agent:nina", by: "user:ana" }]
    say({ t: "waiting", conversation: "chat", waiting: all })
    expect(value().waiting).toEqual(all)
    expect(value().messages).toBe(messages)
  })

  test("a message from a component that left holds the room until it is saved", async () => {
    const { value, unmount } = await inRoom(() => ({
      post: useConversation("chat", ({ post }) => post),
      save: useSaveStatus(),
    }))
    enters("chat")
    expect(value().save).toBe("saved")
    let id: string | null = null
    act(() => {
      id = value().post({ text: "hi" })
    })
    expect(value().save).toBe("saving")
    unmount()
    await settle(15_000)
    expect(to().closedWith).toBeNull()
    expect(to().frames("post")).toMatchObject([{ conversation: "chat", id }])
    say({ t: "posted", conversation: "chat", id, seq: 1 })
    await settle(6_000)
    expect(to().closedWith).toBe(1000)
  })

  test("in one that no component opened, `postIn` does the same", async () => {
    const { value, unmount } = await inRoom(() => useRoom())
    let id: string | null = null
    act(() => {
      id = postIn(value(), "other", { text: "hi" })
    })
    expect(to().frames("open")).toEqual([
      { t: "open", block: "conversation:other" },
    ])
    unmount()
    await settle(15_000)
    expect(to().closedWith).toBeNull()
    enters("other")
    expect(to().frames("post")).toMatchObject([{ conversation: "other", id }])
    say({ t: "posted", conversation: "other", id, seq: 1 })
    await settle(6_000)
    expect(to().closedWith).toBe(1000)
  })
})

describe("someone who is away", () => {
  let visibility: "visible" | "hidden" = "visible"
  const turn = (state: typeof visibility) => {
    visibility = state
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"))
    })
  }
  beforeEach(() => {
    visibility = "visible"
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    )
  })
  const watching = (ms?: number) =>
    renderHook(() => useAway(ms), { wrapper: StrictMode })

  test("60 s with the tab hidden, and coming back is immediate", async () => {
    const { result } = watching()
    turn("hidden")
    await settle(59_999)
    expect(result.current).toBe(false)
    await settle(1)
    expect(result.current).toBe(true)
    // While hidden, a move that still arrives does not bring it back.
    act(() => {
      window.dispatchEvent(new Event("pointermove"))
    })
    expect(result.current).toBe(true)
    turn("visible")
    expect(result.current).toBe(false)
  })

  test("a peek at the tab restarts the count", async () => {
    const { result } = watching()
    turn("hidden")
    await settle(59_999)
    turn("visible")
    turn("hidden")
    await settle(59_999)
    expect(result.current).toBe(false)
    await settle(1)
    expect(result.current).toBe(true)
  })

  test("a tab that starts hidden goes away too", async () => {
    visibility = "hidden"
    const { result } = watching()
    await settle(60_000)
    expect(result.current).toBe(true)
  })

  test.each(["pointermove", "pointerdown", "keydown", "wheel", "focus"])(
    "also when visible and unused, and %s brings it back",
    async (use) => {
      const { result } = watching(1_000)
      await settle(900)
      act(() => {
        window.dispatchEvent(new Event(use))
      })
      await settle(999)
      expect(result.current).toBe(false)
      await settle(1)
      expect(result.current).toBe(true)
      act(() => {
        window.dispatchEvent(new Event(use))
      })
      expect(result.current).toBe(false)
    },
  )

  test("on leaving the screen, it leaves no timer or listener", () => {
    const added = vi.spyOn(globalThis, "addEventListener")
    const removed = vi.spyOn(globalThis, "removeEventListener")
    watching().unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(removed.mock.calls).toEqual(added.mock.calls)
  })
})
