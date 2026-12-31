import type { Line, Message, Turn, Waiting } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { conversationIn, TicketError } from "../src/index.ts"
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
} from "./fixtures.ts"

beforeEach(setUp)
afterEach(tearDown)

const ws = () => FakeSocket.current
const text = (t: string) => [{ type: "text" as const, text: t }]
const answer = (id: string, extra: Partial<Turn> = {}): Turn => ({
  id,
  agent: "agent:nina",
  by: "user:ana",
  replyTo: "m1",
  at: 1,
  v: 0,
  parts: [],
  ...extra,
})
/** A frame from the conversation under test. */
const say = (frame: object, conversation = "chat") =>
  ws().say({ conversation, ...frame })
const lines = (id: string, v: number, ...all: Line[]) => ({
  t: "turn",
  set: [{ id, v, lines: all }],
})
const said = (delta: string): Line => ({ type: "text", delta })
const waits = (id: string, agent = "agent:nina"): Waiting => ({
  id,
  agent,
  by: "user:bruno",
})
const queue = (...waiting: Waiting[]) => say({ t: "waiting", waiting })

function enter(
  messages: Message[] = [],
  answering: Turn[] = [],
  people = init(),
) {
  ws().accept(people)
  say({ t: "conversation", messages, answering })
}

const opens = () => ws().frames("open")

async function opened(messages: Message[] = [], answering: Turn[] = []) {
  const { client, ticket } = clientOf()
  const room = client.room(ROOM).it
  const handle = conversationIn(room, "chat")
  const heard = vi.fn()
  const leave = handle.subscribe(heard)
  await pass(0)
  enter(messages, answering)
  const seqs = () => handle.get().messages.map((m) => m.seq)
  const phase = () => room.get().status.phase
  const it = handle.it
  return {
    client,
    room,
    handle,
    conversation: it,
    ticket,
    heard,
    seqs,
    phase,
    leave,
  }
}

describe("the messages", () => {
  test("stay in seq order, and a repeated one enters only once", async () => {
    const { handle, seqs } = await opened([message(1)])
    say({ t: "message", message: message(3) })
    say({ t: "message", message: message(2) })
    const { messages } = handle.get()
    say({ t: "message", message: message(3) })
    expect(seqs()).toEqual([1, 2, 3])
    expect(handle.get().messages).toBe(messages)
  })

  test("on coming back, what was lost enters without repeating what was there", async () => {
    const { seqs, handle } = await opened([message(1), message(2)])
    ws().hangUp(1006)
    expect(handle.get().messages).toHaveLength(2)
    await pass(200)
    enter([message(2), message(3), message(4)])
    expect(seqs()).toEqual([1, 2, 3, 4])
  })

  test("if the new window does not reach the old one, the old one leaves: there would be a gap", async () => {
    const { seqs, handle } = await opened([message(1), message(2)])
    ws().hangUp(1006)
    await pass(200)
    enter([message(40), message(41)])
    expect(seqs()).toEqual([40, 41])
    expect(handle.get().hasOlder).toBe(true)
  })

  test("a conversation deleted and made again does not mix the two", async () => {
    const { handle } = await opened([message(1), message(2), message(3)])
    ws().hangUp(1006)
    await pass(200)
    enter([message(1, { id: "other" })])
    expect(handle.get().messages.map((m) => m.id)).toEqual(["other"])
  })

  test("the older ones come from outside, and only enter if they reach the first one here", async () => {
    const { conversation, seqs, handle } = await opened([
      message(5),
      message(6),
    ])
    expect(handle.get().hasOlder).toBe(true)
    expect(conversation.addOlder([message(1), message(2), message(3)])).toBe(
      false,
    )
    expect(conversation.addOlder([])).toBe(false)
    expect(seqs()).toEqual([5, 6])
    expect(conversation.addOlder([message(4), message(3), message(5)])).toBe(
      true,
    )
    expect(conversation.addOlder([message(1), message(2)])).toBe(true)
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 6])
    expect(handle.get().hasOlder).toBe(false)
  })

  test("of an id repeated in the API, the first one counts", async () => {
    const { conversation, seqs } = await opened([
      message(3, { id: "m1" }),
      message(4),
    ])
    expect(conversation.addOlder([message(1), message(2)])).toBe(true)
    expect(seqs()).toEqual([1, 2, 4])
  })
})

describe("the answers in progress", () => {
  test("grow piece by piece, and become the message with the same id", async () => {
    const { handle } = await opened([message(1)])
    say({ t: "answering", turn: answer("turn.a") })
    say(lines("turn.a", 1, said("Hi"), said(", ")))
    const tool = { type: "data" as const, id: "t1", name: "tool" }
    say(lines("turn.a", 2, { ...tool, data: "running" }))
    say(lines("turn.a", 3, { ...tool, data: "ready" }, said("Ana")))
    expect(handle.get().answering[0]?.parts).toEqual([
      ...text("Hi, "),
      { ...tool, data: "ready" },
      ...text("Ana"),
    ])
    const done = message(2, { id: "turn.a", replyTo: "m1" })
    say({ t: "message", message: done })
    expect(handle.get()).toMatchObject({ answering: [], messages: [{}, done] })
  })

  test("a repeated piece, or one from an answer that already ended, does nothing", async () => {
    const { handle, heard } = await opened([message(1)], [answer("turn.a")])
    say(lines("turn.a", 1, said("Hi")))
    say({ t: "end", id: "turn.b" })
    heard.mockClear()
    say(lines("turn.a", 1, said("Hi")))
    say(lines("turn.old", 9, said("echo")))
    say({ t: "answering", turn: answer("m1") })
    expect(heard).not.toHaveBeenCalled()
    expect(handle.get().answering.map((l) => l.parts)).toEqual([text("Hi")])
  })

  test("a gap opens the conversation again, without reconnecting, and brings the whole text", async () => {
    const { handle, ticket, phase } = await opened([], [answer("turn.a")])
    say(lines("turn.a", 1, said("One ")))
    expect(opens()).toEqual([])
    say(lines("turn.a", 3, said("three")))
    expect(opens()).toEqual([{ t: "open", block: "conversation:chat" }])
    expect(handle.get().answering[0]?.parts).toEqual(text("One "))
    expect(handle.get().isLoading).toBe(false)
    say({
      t: "conversation",
      messages: [],
      answering: [answer("turn.a", { v: 3, parts: text("One two three") })],
    })
    say(lines("turn.a", 4, said(" four")))
    expect(handle.get().answering[0]?.parts).toEqual(text("One two three four"))
    await pass(600_000)
    expect([ws().closedWith, phase(), opens().length]).toEqual([
      null,
      "live",
      1,
    ])
    expect(ticket).toHaveBeenCalledTimes(1)
  })

  test("after the gap, what arrives before the whole conversation is ignored", async () => {
    const answering = [answer("turn.a"), answer("turn.b")]
    const { handle } = await opened([message(1)], answering)
    say(lines("turn.a", 2, said("two")))
    const before = handle.get()
    say(lines("turn.a", 3, said("three")))
    say(lines("turn.b", 1, said("b")))
    say({ t: "answering", turn: answer("turn.c") })
    queue(waits("m1"))
    say({ t: "message", message: message(2, { id: "turn.b" }) })
    say({ t: "end", id: "turn.a" })
    expect(handle.get()).toBe(before)
    expect(opens()).toHaveLength(1)
    const messages = [message(1), message(2, { id: "turn.b" }), message(3)]
    say({ t: "conversation", messages, answering: [answer("turn.c")] })
    expect(handle.get()).toMatchObject({
      messages,
      answering: [{ id: "turn.c" }],
    })
    say({ t: "message", message: message(4, { id: "turn.c" }) })
    expect(handle.get().answering).toEqual([])
  })

  test("one the room repeats changes its text in place, and goes on from there", async () => {
    const { handle } = await opened(
      [message(1)],
      [answer("turn.a"), answer("turn.b")],
    )
    say(lines("turn.a", 1, said("One two")))
    say({
      t: "answering",
      turn: answer("turn.a", { v: 1, parts: text("One ") }),
    })
    say(lines("turn.a", 2, said("three")))
    const { answering } = handle.get()
    expect(answering.map((l) => l.id)).toEqual(["turn.a", "turn.b"])
    expect(answering[0]).toMatchObject({ v: 2, parts: text("One three") })
    // A room that restarted counts the pieces from zero.
    say({ t: "answering", turn: answer("turn.a", { parts: text("One ") }) })
    say(lines("turn.a", 1, said("four")))
    expect(handle.get().answering[0]?.parts).toEqual(text("One four"))
    expect(opens()).toEqual([])
  })

  test("a gap in one conversation does not touch the other", async () => {
    const { room, handle } = await opened([], [answer("turn.a")])
    const other = conversationIn(room, "other")
    other.subscribe(() => {})
    say(
      { t: "conversation", messages: [], answering: [answer("turn.z")] },
      "other",
    )
    say(lines("turn.a", 5, said("gap")))
    say(lines("turn.z", 1, said("z")), "other")
    expect(other.get().answering[0]?.parts).toEqual(text("z"))
    expect(handle.get().answering[0]?.parts).toEqual([])
    expect(opens().map((f) => f.block)).toEqual([
      "conversation:other",
      "conversation:chat",
    ])
  })

  test("an agent with nothing to say leaves the screen", async () => {
    const { handle } = await opened(
      [],
      [answer("turn.a"), answer("turn.b", { agent: "agent:davi" })],
    )
    say({ t: "end", id: "turn.a" })
    expect(handle.get().answering.map((l) => l.id)).toEqual(["turn.b"])
  })

  describe.each([
    ["stopping", "stop", "stop"],
    ["asking again", "askAgain", "retry"],
  ] as const)("%s", (_, ask, t) => {
    test("is a request, and without a connection it is not sent", async () => {
      const { conversation } = await opened([], [answer("turn.a")])
      expect(conversation[ask]("turn.a")).toBe(true)
      expect(ws().frames(t)).toEqual([
        { t, conversation: "chat", id: "turn.a" },
      ])
      ws().hangUp(1006)
      expect(conversation[ask]("turn.a")).toBe(false)
    })

    test("goes again on coming back, if it was sent close to the drop", async () => {
      const { conversation } = await opened([], [answer("turn.a")])
      conversation[ask]("turn.a")
      conversation[ask]("turn.a")
      ws().hangUp(1006)
      await pass(5_000)
      enter([], [answer("turn.a")])
      expect(ws().frames(t)).toEqual([
        { t, conversation: "chat", id: "turn.a" },
      ])
    })

    test("does not repeat an old or a refused request", async () => {
      const { conversation } = await opened([], [answer("turn.a")])
      const back = async () => {
        ws().hangUp(1006)
        await pass(5_000)
        enter([], [answer("turn.a")])
        return ws().frames(t)
      }
      conversation[ask]("turn.a")
      say({
        t: "refused",
        block: "conversation:chat",
        id: "turn.a",
        code: "busy",
      })
      expect(await back()).toEqual([])
      conversation[ask]("turn.a")
      vi.setSystemTime(Date.now() + 120_000)
      expect(await back()).toEqual([])
    })

    test("does not come back with a conversation that was closed", async () => {
      const { conversation, room, handle, leave } = await opened(
        [],
        [answer("turn.a")],
      )
      // Another open conversation holds the connection.
      conversationIn(room, "other").subscribe(() => {})
      conversation[ask]("turn.a")
      leave()
      await pass(3_000)
      handle.subscribe(() => {})
      say({ t: "conversation", messages: [], answering: [answer("turn.a")] })
      expect(conversation.get().answering).toHaveLength(1)
      expect(ws().frames(t)).toHaveLength(1)
    })

    test("does not go out before the conversation opens again, on coming back", async () => {
      const { conversation } = await opened([], [answer("turn.a")])
      ws().hangUp(1006)
      await pass(5_000)
      ws().accept(init())
      expect(conversation[ask]("turn.a")).toBe(false)
      expect(ws().frames(t)).toEqual([])
      say({ t: "conversation", messages: [], answering: [answer("turn.a")] })
      expect(conversation[ask]("turn.a")).toBe(true)
    })

    test("does not go out from someone who cannot write now, and they stay connected", async () => {
      const room = clientOf().client.room(ROOM).it
      const { it } = conversationIn(room, "chat")
      conversationIn(room, "chat").subscribe(() => {})
      expect(it[ask]("turn.a")).toBe(false)
      await pass(0)
      enter([], [answer("turn.a")], init([here("a1", "ana")], "read"))
      expect(it[ask]("turn.a")).toBe(false)
      expect(ws().frames(t)).toEqual([])
      expect([ws().closedWith, it.get().answering.length]).toEqual([null, 1])
    })
  })

  test("without access, no answer looks as if it were still coming", async () => {
    const { handle, ticket, phase } = await opened(
      [message(1)],
      [answer("turn.a")],
    )
    ticket.mockRejectedValue(new TicketError("not_found"))
    ws().hangUp(4403)
    expect(handle.get().answering).toHaveLength(1)
    await pass(2_000)
    expect([phase(), handle.get().answering]).toEqual(["closed", []])
  })

  test("whoever loses the room stops seeing the conversation, and finds it if the room comes back", async () => {
    const { client, handle, seqs, ticket } = await opened([
      message(5),
      message(6),
    ])
    ticket.mockRejectedValueOnce(new TicketError("not_found"))
    ws().hangUp(4403)
    expect(seqs()).toEqual([5, 6])
    await pass(3_000)
    expect(handle.get()).toMatchObject({ messages: [], hasOlder: false })
    client.retry()
    await pass(0)
    enter([message(5), message(6)])
    expect(seqs()).toEqual([5, 6])
  })

  test("whoever only lost their session still sees what was already loaded", async () => {
    const { phase, seqs, ticket } = await opened([message(1)])
    ticket.mockRejectedValue(new TicketError("unauthenticated"))
    ws().hangUp(4403)
    await pass(3_000)
    expect(phase()).toBe("closed")
    expect(seqs()).toEqual([1])
  })
})

describe("the agents' queue", () => {
  test("arrives with the conversation, and each frame brings the whole queue", async () => {
    const { handle, conversation } = await opened([message(1), message(2)])
    // When nobody waits, the frame has no `waiting`.
    expect(handle.get().waiting).toEqual([])
    const all = [waits("m1"), waits("m1", "agent:davi"), waits("m2")]
    queue(...all)
    expect(handle.get().waiting).toEqual(all)
    expect(conversation.stop("m2")).toBe(true)
    expect(ws().frames("stop")).toMatchObject([{ id: "m2" }])
    queue(waits("m1"))
    expect(handle.get().waiting).toEqual([waits("m1")])
    queue()
    expect(handle.get().waiting).toEqual([])
  })

  test("stays as it was in a drop, and on coming back what the room says counts", async () => {
    const { handle } = await opened([message(1)])
    queue(waits("m1"))
    ws().hangUp(1006)
    expect(handle.get().waiting).toEqual([waits("m1")])
    await pass(200)
    const waiting = [waits("m1"), waits("m2")]
    ws().accept(init())
    say({
      t: "conversation",
      messages: [message(1), message(2)],
      answering: [],
      waiting,
    })
    expect(handle.get().waiting).toEqual(waiting)
    ws().hangUp(1006)
    await pass(1_000)
    enter([message(1), message(2)])
    expect(handle.get().waiting).toEqual([])
  })

  type Opened = Awaited<ReturnType<typeof opened>>

  test.each<[string, (visit: Opened) => void]>([
    ["leaving the conversation", ({ leave }) => leave()],
    [
      "losing access",
      ({ ticket }) => {
        ticket.mockRejectedValue(new TicketError("not_found"))
        ws().hangUp(4403)
      },
    ],
    [
      "someone deleting the conversation",
      () =>
        ws().say({ t: "shut", block: "conversation:chat", code: "not_found" }),
    ],
  ])("%s empties it, along with the answers", async (_, happens) => {
    const visit = await opened([message(1)], [answer("turn.a")])
    queue(waits("m1"))
    happens(visit)
    await pass(3_000)
    expect(visit.handle.get()).toMatchObject({ answering: [], waiting: [] })
  })
})

describe("the conversation that does not open", () => {
  const shut = (code: string) =>
    ws().say({ t: "shut", block: "conversation:chat", code })

  test("says why, keeps trying, and on coming back the reason goes away", async () => {
    const { handle, seqs } = await opened([message(1)])
    shut("unavailable")
    expect(handle.get()).toMatchObject({ error: "unavailable" })
    expect(seqs()).toEqual([1])
    await pass(1_500)
    expect(opens()).toHaveLength(1)
    say({
      t: "conversation",
      messages: [message(1), message(2)],
      answering: [],
    })
    expect(handle.get()).toMatchObject({ error: null, isLoading: false })
    expect(seqs()).toEqual([1, 2])
  })

  test.each(["not_found", "disabled"])(
    "with %s, it leaves the screen, and the room goes on",
    async (code) => {
      const { handle, phase } = await opened([message(1)], [answer("turn.a")])
      shut(code)
      expect(handle.get()).toMatchObject({
        ...{ error: code, isLoading: false },
        ...{ messages: [], answering: [] },
      })
      expect(phase()).toBe("live")
      ws().hangUp(1006)
      expect(handle.get().error).toBe(code)
    },
  )
})

test("loading only lasts until the first time, and a drop does not bring it back", async () => {
  const { handle, leave } = await opened()
  expect(handle.get().isLoading).toBe(false)
  ws().hangUp(1006)
  expect(handle.get().isLoading).toBe(false)
  leave()
  await pass(3_000)
  expect(handle.get().isLoading).toBe(true)
})

test("coming back to the conversation shows at once what was there, and what was missing enters later", async () => {
  const { room, handle, leave, seqs } = await opened([message(1), message(2)])
  room.subscribe(() => {})
  leave()
  await pass(3_000)
  handle.subscribe(() => {})
  expect(seqs()).toEqual([1, 2])
  await pass(0)
  enter([message(2), message(3)])
  expect(seqs()).toEqual([1, 2, 3])
})

describe("whoever types", () => {
  const kits = () =>
    ws()
      .frames("here")
      .map((f) => f.kit)
  const on = (typing: string) => ({ cursor: null, typing })

  test("is announced once, and stops 4 s after the last key", async () => {
    const { conversation } = await opened()
    conversation.setTyping(true)
    await pass(3_000)
    conversation.setTyping(true)
    await pass(3_999)
    expect(kits()).toEqual([on("chat")])
    await pass(80)
    expect(kits()).toEqual([on("chat"), null])
  })

  test("sending the message ends the typing", async () => {
    const { conversation } = await opened()
    conversation.setTyping(true)
    await pass(80)
    conversation.post({ text: "hi" })
    await pass(5_000)
    expect(kits()).toEqual([on("chat"), null])
  })

  test("leaving the conversation ends it too, before telling the room to stop", async () => {
    const { conversation, room, leave } = await opened()
    room.client.hold(ROOM)
    conversation.setTyping(true)
    await pass(80)
    leave()
    await pass(3_000)
    expect(
      ws()
        .frames()
        .map(({ t, kit, block }) => [t, kit ?? block]),
    ).toEqual([
      ["here", on("chat")],
      ["here", undefined],
      ["close", "conversation:chat"],
    ])
  })

  test("shows only other people, and nobody while the connection is down", async () => {
    const people = [here("a1", "ana"), here("b1", "bruno", null, on("chat"))]
    const room = clientOf().client.room(ROOM).it
    const handle = conversationIn(room, "chat")
    handle.subscribe(() => {})
    await pass(0)
    enter([], [], init(people))
    handle.it.setTyping(true)
    ws().say({ t: "people", set: [here("c1", "carla", {})], gone: [] })
    const before = handle.get().typing
    expect(before.map((p) => p.name)).toEqual(["bruno"])
    expect(room.get().people).toHaveLength(3)
    say({ t: "message", message: message(1) })
    expect(handle.get().typing).toBe(before)
    ws().hangUp(1006)
    expect(handle.get().typing).toEqual([])
  })

  test("is per conversation, and typing in another leaves this one", async () => {
    const { conversation, room, handle } = await opened()
    const other = conversationIn(room, "other")
    other.subscribe(() => {})
    const names = () =>
      [handle, other].map((f) =>
        f
          .get()
          .typing.map((p) => p.name)
          .join(),
      )
    const at = (typing: string) => ({
      ...{ t: "people", gone: [] },
      set: [here("b1", "bruno", null, on(typing))],
    })
    ws().say(at("chat"))
    expect(names()).toEqual(["bruno", ""])
    ws().say(at("other"))
    expect(names()).toEqual(["", "bruno"])
    conversation.setTyping(true)
    await pass(80)
    other.it.setTyping(true)
    // The first one's deadline passes, and does not clear the second one's typing.
    await pass(3_950)
    other.it.setTyping(true)
    await pass(1_000)
    expect(kits()).toEqual([on("chat"), on("other")])
  })

  test("opening the conversation shows who was already typing in it", async () => {
    const { room } = await opened()
    const bruno = here("b1", "bruno", null, on("other"))
    ws().say({ t: "people", set: [bruno], gone: [] })
    const other = conversationIn(room, "other")
    const leave = other.subscribe(() => {})
    expect(other.get().typing.map((p) => p.name)).toEqual(["bruno"])
    leave()
    await pass(3_000)
    expect(other.get().typing).toEqual([])
  })
})
