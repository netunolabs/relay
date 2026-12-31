// @vitest-environment jsdom
import { Close, type Level, MAX_POST_CHARS } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  conversationIn,
  postIn,
  type RelayIssue,
  TicketError,
} from "../src/index.ts"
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

const DAY = 86_400_000

beforeEach(() => {
  setUp()
  localStorage.clear()
})
afterEach(tearDown)

const ws = () => FakeSocket.current
const posts = () =>
  ws()
    .frames("post")
    .map((f) => f.id)

const ofAna = (seq: number, id: string) =>
  message(seq, { id, actor: "user:ana" })

/** A frame from a conversation. */
const say = (frame: object, conversation = "chat") =>
  ws().say({ conversation, ...frame })
const refuse = (id: string, code: string) =>
  ws().say({ t: "refused", block: "conversation:chat", id, code })

function enter(messages: object[] = [], level: Level = "write") {
  ws().accept(init([here("a1", "ana")], level))
  say({ t: "conversation", messages, answering: [] })
}

/**
 * A visit to the conversation. Without closing the previous one, it is another tab, or the page
 * reloaded.
 */
async function visit(person = "user:ana") {
  const { client, ticket } = clientOf({ person })
  const room = client.room(ROOM).it
  const issues: RelayIssue[] = []
  room.onIssue.add((issue) => issues.push(issue))
  const handle = conversationIn(room, "chat")
  const leave = handle.subscribe(() => {})
  await pass(0)
  const outgoing = () =>
    handle.get().outgoing.map(({ id, state, code }) => [id, state, code])
  const { it: conversation } = handle
  const post = (text: string, to?: string[]) => conversation.post({ text, to })
  return {
    client,
    room,
    handle,
    conversation,
    post,
    ticket,
    outgoing,
    issues,
    leave,
  }
}

async function opened() {
  const visited = await visit()
  enter()
  return visited
}

const idOf = (id: string | null) => {
  if (!id) throw new Error("no id")
  return id
}

describe("sending", () => {
  test("goes out at once, and leaves `outgoing` when it becomes a message", async () => {
    const { post, handle, outgoing } = await opened()
    const id = idOf(post("hi", ["agent:nina", "agent:nina"]))
    expect(ws().frames("post")).toEqual([
      {
        t: "post",
        conversation: "chat",
        id,
        parts: [{ type: "text", text: "hi" }],
        to: ["agent:nina"],
      },
    ])
    expect(outgoing()).toEqual([[id, "sending", undefined]])
    say({ t: "message", message: ofAna(1, id) })
    expect(handle.get()).toMatchObject({ outgoing: [], messages: [{ id }] })
    say({ t: "posted", id, seq: 1 })
    expect(localStorage).toHaveLength(0)
  })

  test("one at a time, in the order they were written", async () => {
    const { post } = await opened()
    const ids = [post("one"), post("two"), post("three")]
    expect(posts()).toEqual(ids.slice(0, 1))
    say({ t: "posted", id: ids[0], seq: 1 })
    expect(posts()).toEqual(ids.slice(0, 2))
    say({ t: "posted", id: ids[1], seq: 2 })
    expect(posts()).toEqual(ids)
  })

  test("what is not a message enters nowhere", async () => {
    const { conversation, post, outgoing } = await opened()
    const agents = ["a", "b", "c", "d"].map((a) => `agent:${a}`)
    expect(conversation.post({ parts: [] })).toBeNull()
    expect(conversation.post({})).toBeNull()
    expect(post("hi", agents)).toBeNull()
    expect(post("hi", ["user:bruno"])).toBeNull()
    expect([posts(), outgoing(), localStorage.length]).toEqual([[], [], 0])
  })

  test("what does not become JSON, or has an id the room does not accept, does not enter either", async () => {
    const { conversation, room } = await opened()
    const loop: Record<string, unknown> = {}
    loop.self = loop
    for (const data of [1n, loop])
      expect(
        postIn(room, "other", {
          parts: [{ type: "data", id: "a", name: "n", data }],
        }),
      ).toBeNull()
    for (const id of ["order:42", "a.b", "", "x".repeat(65)])
      expect(conversation.post({ id, text: "hi" })).toBeNull()
    await pass(10_000)
    expect(posts()).toEqual([])
    const open = ws()
      .frames("open")
      .map((f) => f.block)
    const closed = ws()
      .frames("close")
      .map((f) => f.block)
    expect(closed).toEqual(open)
  })

  test("what is checked is what goes on the wire", async () => {
    const { conversation } = await opened()
    const data = { at: new Date(0), none: undefined }
    conversation.post({
      parts: [{ type: "data", id: "d1", name: "note\0", data }],
    })
    expect(ws().frames("post")[0]?.parts).toEqual([
      {
        type: "data",
        id: "d1",
        name: "note",
        data: { at: "1970-01-01T00:00:00.000Z" },
      },
    ])
  })
})

describe("without a connection", () => {
  test("it waits, and on coming back sends what the room did not confirm, with the same id", async () => {
    const { post, outgoing } = await opened()
    const [one, two] = [post("one"), post("two")]
    ws().hangUp(1006)
    const three = post("three")
    expect(outgoing().map(([, state]) => state)).toEqual(
      Array(3).fill("sending"),
    )
    await pass(200)
    ws().accept(init())
    expect(posts()).toEqual([])
    say({
      t: "conversation",
      messages: [ofAna(1, one ?? "")],
      answering: [],
    })
    expect(posts()).toEqual([two])
    say({ t: "posted", id: two, seq: 2 })
    expect(posts()).toEqual([two, three])
  })

  test("one from another person with the same id does not delete the one here, which the room refuses", async () => {
    const { conversation, outgoing, issues } = await opened()
    const theirs = message(7, { id: "task-42", actor: "user:bruno" })
    ws().hangUp(Close.unavailable)
    conversation.post({ id: "task-42", text: "ana's text" })
    await pass(3_000)
    enter([theirs])
    expect(conversation.addOlder([{ ...theirs, seq: 6 }])).toBe(true)
    say({ t: "message", message: theirs })
    expect(posts()).toEqual(["task-42"])
    refuse("task-42", "conflict")
    expect(outgoing()).toEqual([["task-42", "refused", "conflict"]])
    expect(issues).toMatchObject([{ id: "task-42", code: "conflict" }])
    expect(localStorage).toHaveLength(1)
  })

  test("discarded in another tab, it does not go out from this one on coming back", async () => {
    const one = await opened()
    ws().hangUp(Close.unavailable)
    const id = idOf(one.post("this was not to be sent"))
    const next = idOf(one.post("this one is"))
    const other = await visit()
    expect(other.outgoing()).toEqual([
      [id, "unsent", undefined],
      [next, "unsent", undefined],
    ])
    other.leave()
    other.conversation.discard(id)
    await pass(3_000)
    enter()
    expect(posts()).toEqual([next])
    expect(one.outgoing()).toEqual([[next, "sending", undefined]])
  })

  test("in an app the room no longer serves, it goes back to the person", async () => {
    const { post, outgoing } = await opened()
    const sent = idOf(post("on its way"))
    ws().hangUp(Close.outdated)
    const later = idOf(post("later"))
    expect(outgoing()).toEqual([
      [sent, "unsent", undefined],
      [later, "unsent", undefined],
    ])
  })

  test("someone who becomes read-only does not send: the message goes back to the person", async () => {
    const { conversation, post, outgoing } = await opened()
    const id = idOf(post("one"))
    ws().hangUp(Close.kicked, "revoked")
    await pass(1_200)
    enter([], "read")
    expect(outgoing()).toEqual([[id, "unsent", undefined]])
    conversation.retry(id)
    const late = post("two")
    expect(outgoing().map(([, state]) => state)).toEqual(["unsent", "unsent"])
    ws().hangUp(1006)
    await pass(1_000)
    enter()
    expect(posts()).toEqual([])
    conversation.retry(idOf(late))
    expect(posts()).toEqual([late])
  })

  test("a client that closes gives the message back, and the conversation starts over", async () => {
    const { client, post, handle, outgoing } = await opened()
    const id = post("one")
    client.close()
    expect(outgoing()).toEqual([[id, "unsent", undefined]])
    expect(handle.get().isLoading).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  test("without access, too", async () => {
    const { post, outgoing, ticket } = await opened()
    const id = post("one")
    ticket.mockRejectedValue(new TicketError("not_found"))
    ws().hangUp(Close.kicked, "revoked")
    await pass(1_200)
    expect(outgoing()).toEqual([[id, "unsent", undefined]])
  })

  test("on a relay that keeps no conversations, it goes back to the person, and nothing is left to send", async () => {
    const { room, post, outgoing } = await visit()
    const id = post("one")
    expect(room.get().save).toBe("local")
    ws().accept(init([here("a1", "ana")]))
    ws().say({ t: "shut", block: "conversation:chat", code: "disabled" })
    const late = post("two")
    ws().hangUp(1006)
    await pass(1_000)
    ws().accept(init([here("a1", "ana")]))
    await pass(600_000)
    expect(outgoing()).toEqual([
      [id, "unsent", undefined],
      [late, "unsent", undefined],
    ])
    expect(room.get().save).toBe("saved")
    expect([posts(), ws().frames("open")]).toEqual([[], []])
  })

  test.each([
    ["on the same connection", 3_000],
    ["on another one", 6_000],
  ])(
    "leaving without the confirmation lets the person decide about the message, and coming back %s does not send it",
    async (_, ms) => {
      const { post, handle, outgoing, leave } = await opened()
      const id = post("one")
      leave()
      await pass(ms)
      const late = post("two")
      const left = [
        [id, "unsent", undefined],
        [late, "unsent", undefined],
      ]
      expect(outgoing()).toEqual(left)
      ws().sent.length = 0
      handle.subscribe(() => {})
      await pass(0)
      if (ms === 6_000) ws().accept(init())
      expect(FakeSocket.all).toHaveLength(ms / 3_000)
      say({ t: "conversation", messages: [], answering: [] })
      await pass(60_000)
      expect(posts()).toEqual([])
      expect(outgoing()).toEqual(left)
    },
  )
})

describe("the refusal", () => {
  test.each(["busy", "day", "too_big", "conflict"] as const)(
    "%s gives the text back, and the next one goes on",
    async (code) => {
      const { conversation, post, outgoing, handle } = await opened()
      const [one, two] = [idOf(post("one")), idOf(post("two"))]
      refuse(one, code)
      expect(outgoing()).toEqual([
        [one, "refused", code],
        [two, "sending", undefined],
      ])
      expect(handle.get().outgoing[0]?.parts).toEqual([
        { type: "text", text: "one" },
      ])
      say({ t: "posted", id: two, seq: 1 })
      conversation.retry(one)
      expect(outgoing()).toEqual([[one, "sending", undefined]])
      expect(posts()).toEqual([one, two, one])
    },
  )

  test("one that is too big never leaves: the room would close the connection for good", async () => {
    const { conversation, post, outgoing } = await opened()
    // Quotes and backslashes count twice in JSON, which is what the room measures.
    const id = idOf(post('"'.repeat(MAX_POST_CHARS / 2)))
    conversation.retry(id)
    expect(outgoing()).toEqual([[id, "refused", "too_big"]])
    expect(posts()).toEqual([])
  })

  test.each(["bad_message", "too_big"] as const)(
    "the one that makes the room close with %s does not loop, and it is the only one to stop",
    async (code) => {
      const { client, post, conversation, outgoing, issues } = await opened()
      const [one, two] = [idOf(post("bad")), idOf(post("good"))]
      ws().hangUp(Close[code], "bad message")
      expect(outgoing()).toEqual([
        [one, "refused", "malformed"],
        [two, "unsent", undefined],
      ])
      expect(issues).toEqual([
        { source: "message", conversation: "chat", id: one, code: "malformed" },
        { source: "room", code },
      ])
      client.retry()
      await pass(0)
      enter()
      expect(posts()).toEqual([])
      conversation.retry(two)
      expect(posts()).toEqual([two])
    },
  )

  test("if the message was not the last block frame, it only goes back to the person", async () => {
    const { room, post, outgoing, issues, conversation } = await opened()
    const other = conversationIn(room, "other")
    other.subscribe(() => {})
    say({ t: "conversation", messages: [], answering: [] }, "other")
    const [one, late] = [idOf(post("one")), other.it.post({ text: "two" })]
    ws().hangUp(Close.bad_message)
    expect(outgoing()).toEqual([[one, "unsent", undefined]])
    expect(other.get().outgoing).toMatchObject([
      { id: late, state: "refused", code: "malformed" },
    ])
    expect(issues.map((i) => i.source)).toEqual(["message", "room"])
    room.retry()
    await pass(0)
    enter()
    conversation.retry(one)
    expect(posts()).toEqual([one])
  })

  test.each(["stop", "askAgain"] as const)(
    "a `%s` after it also clears it of the blame",
    async (ask) => {
      const { conversation, post, outgoing } = await opened()
      const one = post("one")
      expect(conversation[ask]("turn.a")).toBe(true)
      ws().hangUp(Close.bad_message)
      expect(outgoing()).toEqual([[one, "unsent", undefined]])
    },
  )

  test("that of an `askAgain` is reported to the app, and does not touch what is left to send", async () => {
    const { conversation, post, handle, issues } = await opened()
    const [one, two] = [post("one"), post("two")]
    const before = handle.get()
    conversation.askAgain("turn.a")
    refuse("turn.a", "busy")
    expect(issues).toEqual([
      { source: "message", conversation: "chat", id: "turn.a", code: "busy" },
    ])
    expect(handle.get()).toBe(before)
    expect(posts()).toEqual([one])
    say({ t: "posted", id: one, seq: 1 })
    expect(posts()).toEqual([one, two])
  })

  test("one already saved is not blamed for what came later", async () => {
    const { post, outgoing, handle, issues } = await opened()
    const id = idOf(post("one"))
    say({ t: "message", message: ofAna(1, id) })
    ws().hangUp(Close.bad_message)
    expect(outgoing()).toEqual([])
    expect(handle.get().messages).toHaveLength(1)
    expect(issues).toEqual([{ source: "room", code: "bad_message" }])
  })

  test("discarded, it no longer goes out or comes back later", async () => {
    const { conversation, post, outgoing } = await opened()
    const [one, two] = [post("one"), idOf(post("two"))]
    conversation.discard(two)
    say({ t: "posted", id: one, seq: 1 })
    expect(posts()).toEqual([one])
    expect([outgoing(), localStorage.length]).toEqual([[], 0])
  })
})

test("entering and leaving an idle conversation re-renders nothing", async () => {
  const room = clientOf().client.room(ROOM).it
  const handle = conversationIn(room, "chat")
  const before = handle.get()
  const heard = vi.fn()
  handle.subscribe(heard)
  await pass(0)
  handle.close()
  expect(handle.get()).toBe(before)
  expect(heard).not.toHaveBeenCalled()
})

describe("after a reload", () => {
  test("what was not confirmed comes back as `unsent`, in order, and never goes out by itself", async () => {
    const first = await opened()
    const one = first.post("one", ["agent:nina"])
    await pass(1)
    const two = idOf(first.post("two"))
    const second = await visit()
    const left = [
      [one, "unsent", undefined],
      [two, "unsent", undefined],
    ]
    expect(second.outgoing()).toEqual(left)
    enter()
    await pass(60_000)
    expect(posts()).toEqual([])
    expect(second.handle.get().outgoing[0]?.to).toEqual(["agent:nina"])
    second.conversation.retry(two)
    expect(posts()).toEqual([two])
  })

  test("one that had already arrived goes away, even if it was confirmed to another tab", async () => {
    const first = await opened()
    const id = idOf(first.post("one"))
    const second = await visit()
    enter([ofAna(1, id)])
    expect(second.outgoing()).toEqual([])
    expect(localStorage).toHaveLength(0)
  })

  test("one from another tab, which closed before knowing, goes away when the room shows it here", async () => {
    const here = await opened()
    const other = await visit()
    enter()
    const id = idOf(other.post("one"))
    other.client.close()
    expect(localStorage).toHaveLength(1)
    FakeSocket.all[0]?.say({
      t: "message",
      conversation: "chat",
      message: ofAna(1, id),
    })
    expect(here.handle.get().messages).toHaveLength(1)
    expect(localStorage).toHaveLength(0)
  })

  test("one that shows up in an older page goes away too", async () => {
    const first = await opened()
    const id = idOf(first.post("one"))
    const second = await visit()
    enter([message(60)])
    expect(second.outgoing()).toHaveLength(1)
    second.conversation.addOlder([ofAna(59, id)])
    expect(second.outgoing()).toEqual([])
  })

  test("another person in the same browser sees nothing", async () => {
    const first = await opened()
    first.post("secret")
    const other = await visit("user:bruno")
    expect(other.outgoing()).toEqual([])
    expect(localStorage).toHaveLength(1)
  })

  test("a kept one that cannot be read is deleted, and does not block the conversation", async () => {
    const parts = ["user:ana", ROOM, "post", "chat"].map(encodeURIComponent)
    const key = (id: string) => ["realtime1", ...parts, id].join(":")
    localStorage.setItem(key("a"), "{half of it")
    localStorage.setItem(key("b"), '{"id":"b","parts":[]}')
    localStorage.setItem("from another app", "stays")
    const { outgoing } = await opened()
    expect(outgoing()).toEqual([])
    expect(Object.keys(localStorage)).toEqual(["from another app"])
  })

  /** The browser has no room left. */
  const fill = () =>
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError")
    })

  const savedOf = ({ handle }: Awaited<ReturnType<typeof visit>>) =>
    handle.get().outgoing.map((p) => p.isKept)

  test("what the browser did not keep says so, and is kept when the network drops", async () => {
    const full = fill()
    const first = await opened()
    const id = idOf(first.post("one"))
    expect(savedOf(first)).toEqual([false])
    full.mockRestore()
    ws().hangUp(1006)
    expect(savedOf(first)).toEqual([true])
    const second = await visit()
    expect(second.outgoing()).toEqual([[id, "unsent", undefined]])
    expect(savedOf(second)).toEqual([true])
  })

  test("trying again also keeps what had no room", async () => {
    const full = fill()
    const first = await opened()
    const id = idOf(first.post("one"))
    refuse(id, "busy")
    expect(savedOf(first)).toEqual([false])
    full.mockRestore()
    first.conversation.retry(id)
    expect(savedOf(first)).toEqual([true])
    const second = await visit()
    expect(second.outgoing()).toHaveLength(1)
  })

  test("without room to keep it, the conversation goes on", async () => {
    const full = fill()
    const { post, outgoing } = await opened()
    const id = post("one")
    expect(full).toHaveBeenCalled()
    expect(posts()).toEqual([id])
    vi.stubGlobal("localStorage", undefined)
    say({ t: "posted", id, seq: 1 })
    post("two")
    expect(outgoing()).toHaveLength(1)
  })
})

describe("the one stuck in the past", () => {
  test("older than 7 days, it leaves with a report, and a newer one goes back to the person", async () => {
    const first = await opened()
    const old = idOf(first.post("old"))
    await pass(DAY)
    const fresh = idOf(first.post("new"))
    first.client.close()
    vi.setSystemTime(Date.now() + 6 * DAY + 1)
    const second = await visit()
    enter()
    expect(second.issues).toEqual([
      { source: "message", conversation: "chat", id: old, code: "expired" },
    ])
    expect(second.outgoing()).toEqual([[fresh, "unsent", undefined]])
    expect(Object.keys(localStorage)).toHaveLength(1)
    second.client.close()
    const third = await visit()
    enter()
    expect(third.issues).toEqual([])
  })

  test("also in a tab that slept with it unsent: it does not go out on coming back", async () => {
    const { post, outgoing, issues } = await opened()
    ws().hangUp(1006)
    const id = idOf(post("one"))
    vi.setSystemTime(Date.now() + 7 * DAY + 1)
    await pass(1_000)
    enter()
    expect([posts(), outgoing()]).toEqual([[], []])
    expect(issues).toMatchObject([{ id, code: "expired" }])
    expect(localStorage).toHaveLength(0)
  })

  test("one the room already had is not reported", async () => {
    const { post, issues, handle } = await opened()
    const id = idOf(post("one"))
    ws().hangUp(1006)
    vi.setSystemTime(Date.now() + 8 * DAY)
    await pass(1_000)
    enter([ofAna(1, id)])
    expect(issues).toEqual([])
    expect(handle.get()).toMatchObject({ outgoing: [], messages: [{ id }] })
  })
})

describe("in a conversation nobody opened", () => {
  async function inRoom() {
    const { client, ticket } = clientOf()
    const handle = client.room(ROOM)
    const leave = handle.subscribe(() => {})
    await pass(0)
    ws().accept(init())
    return { client, ticket, room: handle.it, leave }
  }

  test("it opens, sends, holds until it is saved, and only then closes", async () => {
    const { room, leave } = await inRoom()
    const id = idOf(postIn(room, "chat", { text: "hi", to: ["agent:nina"] }))
    leave()
    expect(ws().frames("open")).toEqual([
      { t: "open", block: "conversation:chat" },
    ])
    expect(posts()).toEqual([])
    say({ t: "conversation", messages: [], answering: [] })
    expect(posts()).toEqual([id])
    // With nobody in the room, it only waits for the confirmation.
    ws().hangUp(1006)
    await pass(10_000)
    enter()
    expect(posts()).toEqual([id])
    await pass(60_000)
    expect(ws().closedWith).toBeNull()
    say({ t: "posted", id, seq: 1 })
    await pass(3_000)
    expect(ws().frames("close")).toEqual([
      { t: "close", block: "conversation:chat" },
    ])
    await pass(3_000)
    expect(ws().closedWith).toBe(1000)
    expect(localStorage).toHaveLength(0)
  })

  test("it also lets go of the conversation when the room refuses, or when the person gives up", async () => {
    const { room } = await inRoom()
    const one = idOf(postIn(room, "chat", { text: "one" }))
    say({ t: "conversation", messages: [], answering: [] })
    refuse(one, "busy")
    await pass(3_000)
    expect(ws().frames("close")).toHaveLength(1)
    const two = idOf(postIn(room, "chat", { text: "two" }))
    conversationIn(room, "chat").it.discard(two)
    await pass(3_000)
    expect(ws().frames("close")).toHaveLength(2)
    expect(conversationIn(room, "chat").get().outgoing).toMatchObject([
      { id: one },
    ])
  })

  test("one that is invalid holds nothing, and the same id does not enter twice", async () => {
    const { room } = await inRoom()
    expect(postIn(room, "chat", { parts: [] })).toBeNull()
    await pass(3_000)
    expect(ws().frames("close")).toHaveLength(1)
    const ids = [1, 2].map(() => postIn(room, "chat", { text: "a", id: "x1" }))
    say({ t: "conversation", messages: [], answering: [] })
    expect([ids, posts()]).toEqual([["x1", "x1"], ["x1"]])
    say({ t: "posted", id: "x1", seq: 1 })
    await pass(3_000)
    expect(ws().frames("close")).toHaveLength(2)
  })

  test("the same request, repeated after a reload or a refusal, goes out again", async () => {
    const ask = { id: "summary-42", text: "summarize" }
    const before = await visit()
    expect(postIn(before.room, "other", ask)).toBe(ask.id)
    const { room } = await visit()
    expect(postIn(room, "other", ask)).toBe(ask.id)
    enter()
    say({ t: "conversation", messages: [], answering: [] }, "other")
    expect(posts()).toEqual([ask.id])
    ws().say({
      t: "refused",
      block: "conversation:other",
      id: ask.id,
      code: "busy",
    })
    postIn(room, "other", ask)
    expect(posts()).toEqual([ask.id, ask.id])
  })

  test("one left for the person to send is reported: nobody would see it", async () => {
    const { client, room, issues, ticket } = await opened()
    ticket.mockRejectedValueOnce(new TicketError("unauthenticated"))
    ws().hangUp(Close.kicked)
    await pass(3_000)
    const id = idOf(postIn(room, "other", { text: "hi" }))
    const want = {
      source: "message",
      conversation: "other",
      id,
      code: "unsent",
    }
    expect(issues).toEqual([{ source: "room", code: "unauthenticated" }, want])
    client.retry()
    await pass(0)
    enter()
    await pass(10_000)
    expect(posts()).toEqual([])
    expect(conversationIn(room, "other").get().outgoing).toMatchObject([
      { id, state: "unsent" },
    ])
  })
})

test("two conversations at the same time do not mix", async () => {
  const { room, post, outgoing, handle, conversation } = await opened()
  const other = conversationIn(room, "chat:2")
  other.subscribe(() => {})
  say({ t: "conversation", messages: [message(9)], answering: [] }, "chat:2")
  const one = idOf(post("here"))
  const two = idOf(other.it.post({ text: "there" }))
  // Each one has its own queue: a stopped one does not hold the other.
  expect(ws().frames("post")).toMatchObject([
    { conversation: "chat", id: one },
    { conversation: "chat:2", id: two },
  ])
  expect(Object.keys(localStorage)).toHaveLength(2)
  say({ t: "posted", id: two, seq: 10 }, "chat:2")
  say({ t: "message", message: message(1) })
  expect(outgoing()).toEqual([[one, "sending", undefined]])
  expect(other.get()).toMatchObject({ outgoing: [], messages: [{ seq: 9 }] })
  expect(handle.get().messages.map((m) => m.seq)).toEqual([1])
  expect(room.get().save).toBe("saving")
  // The name of one is a prefix of the other's: what one keeps does not belong to the other.
  const again = await visit()
  expect(again.outgoing().map(([id]) => id)).toEqual([one])
  expect(conversationIn(again.room, "chat:2").get().outgoing).toEqual([])
  conversation.discard(one)
  expect(room.get().save).toBe("saved")
})

test("the save status follows the messages", async () => {
  const { room, post } = await opened()
  const sync = () => room.get().save
  const id = post("one")
  expect(sync()).toBe("saving")
  ws().hangUp(1006)
  expect(sync()).toBe("local")
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError")
  })
  const two = post("two")
  expect(sync()).toBe("unsaved")
  await pass(1_000)
  enter([ofAna(1, id ?? ""), ofAna(2, two ?? "")])
  expect(sync()).toBe("saved")
})
