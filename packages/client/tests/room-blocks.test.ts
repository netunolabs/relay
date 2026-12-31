// @vitest-environment jsdom
import {
  type Block,
  Close,
  conversationBlock,
  DOC,
  type DocMessage,
  fromBase64Url,
  type OpenRefusal,
  openingOf,
  packDoc,
  packOpen,
  readDoc,
} from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { BlockFrame } from "../src/frames.ts"
import {
  type ClosedReason,
  conversationIn,
  type RelayIssue,
  type Room,
  type Ticket,
  TicketError,
} from "../src/index.ts"
import type { RoomBlock } from "../src/room.ts"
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
const SECOND = 1_000

/** A block that only notes what the room tells it. */
class FakeBlock implements RoomBlock {
  readonly block: Block
  readonly calls: string[] = []
  onShut: () => void = () => {}

  constructor(block: Block) {
    this.block = block
  }
  leveled(level: string) {
    this.calls.push(`level ${level}`)
  }
  received(frame: BlockFrame) {
    this.calls.push(frame.t)
  }
  dropped() {
    this.calls.push("dropped")
  }
  ended(reason: ClosedReason) {
    this.calls.push(`ended ${reason}`)
  }
  shut(code: OpenRefusal) {
    this.calls.push(`shut ${code}`)
    this.onShut()
  }
  blamed() {
    this.calls.push("blamed")
  }
}

/** The doc, seen from the connection: it asks with a number and what it already has. */
class FakeDoc extends FakeBlock {
  n = 1
  vector = new Uint8Array([0])

  constructor() {
    super(DOC)
  }
  opening() {
    return packOpen({ n: this.n, editor: 3, vector: this.vector })
  }
  read({ t }: DocMessage) {
    this.calls.push(t)
  }
}

const chat = (name = "chat") => new FakeBlock(conversationBlock(name))
const conversation = (name = "chat", messages: object[] = []) => ({
  ...{ t: "conversation", conversation: name, messages, answering: [] },
})
const shut = (block: Block, code: OpenRefusal) => ({ t: "shut", block, code })

/** Which blocks asked to open through a message, in order. */
const asked = (one = ws()) => one.frames("open").map((f) => f.block)
const closed = (one = ws()) => one.frames("close").map((f) => f.block)

/** A room waiting for its ticket, with these blocks. */
function waiting(...blocks: RoomBlock[]) {
  const held = Promise.withResolvers<Ticket>()
  const ticket = vi.fn(() => held.promise)
  const { client } = clientOf({ ticket })
  const handle = client.room(ROOM)
  handle.subscribe(() => {})
  const room = handle.it
  const leaves = blocks.map((b) => room.attach(b))
  const grant = () =>
    held.resolve({
      ticket: "t",
      url: "wss://p.test",
      room: ROOM,
      level: "write",
    })
  return { client, room, handle, ticket, leaves, grant }
}

const issuesOf = (room: Room) => {
  const issues: RelayIssue[] = []
  room.onIssue.add((issue) => issues.push(issue))
  return issues
}

describe("one connection for everything", () => {
  test("presence, the doc and two conversations share one ticket, and each one only gets its own", async () => {
    const doc = new FakeDoc()
    const { client, ticket } = clientOf()
    const handle = client.room(ROOM)
    handle.subscribe(() => {})
    const room = handle.it
    room.attach(doc)
    const [one, two] = [
      conversationIn(room, "one"),
      conversationIn(room, "two"),
    ]
    one.subscribe(() => {})
    two.subscribe(() => {})
    await pass(0)
    expect([ticket.mock.calls.length, FakeSocket.all.length]).toEqual([1, 1])
    const { query } = ws()
    expect(query.getAll("conversation")).toEqual(["one", "two"])
    const opening = readDoc(fromBase64Url(query.get("doc") ?? ""))
    expect(opening && openingOf(opening)).toMatchObject({ n: 1, editor: 3 })
    ws().accept(init([here("a1", "ana"), here("b1", "bruno")]))
    ws().say({ t: "doc", write: true, editor: 3, gen: 1, blocked: null })
    ws().say(packDoc("all", 1))
    ws().say(conversation("one", [message(1)]))
    ws().say(conversation("two", [message(1), message(2)]))
    ws().say({ t: "sum", sum: "x" })
    expect(doc.calls).toEqual(["level write", "doc", "all", "sum"])
    expect([one, two].map((f) => f.get().messages.length)).toEqual([1, 2])
    expect(handle.get().people).toHaveLength(2)
    // Everything already went in the URL.
    expect(ws().sent).toEqual(["ping"])
    await pass(60 * SECOND)
    expect(asked()).toEqual([])
  })

  test("a doc that does not fit in the URL goes as a message after the init", async () => {
    const doc = new FakeDoc()
    doc.vector = new Uint8Array(1_500)
    const { grant } = waiting(chat(), doc)
    grant()
    await pass(0)
    expect(ws().query.has("doc")).toBe(false)
    expect(ws().query.getAll("conversation")).toEqual(["chat"])
    ws().open()
    expect(ws().docs()).toEqual([])
    ws().say(init())
    const [opening] = ws().docs("open").map(openingOf)
    expect(opening?.vector).toHaveLength(1_500)
    expect(ws().url.length).toBeLessThan(200)
  })

  test("with more than 16 conversations, the others go through messages", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `c${i}`)
    const { grant } = waiting(...names.map(chat))
    grant()
    await pass(0)
    expect(ws().query.getAll("conversation")).toEqual(names.slice(0, 16))
    ws().accept(init())
    expect(asked()).toEqual(names.slice(16).map(conversationBlock))
  })

  test("a block opened after the connection is asked for at once, and does not open another", async () => {
    const { room } = await entered()
    const [doc, one] = [new FakeDoc(), chat("one")]
    room.attach(doc)
    room.attach(one)
    expect(ws().docs("open")).toHaveLength(1)
    expect(asked()).toEqual(["conversation:one"])
    ws().say(conversation("one"))
    expect(one.calls).toEqual(["conversation"])
    expect(FakeSocket.all).toHaveLength(1)
  })

  test("whoever arrives with the room dropped, or waiting for the ticket, goes on the next connection", async () => {
    const { room } = await entered()
    ws().hangUp(1006)
    room.attach(chat("one"))
    await pass(100)
    room.attach(chat("two"))
    await pass(100)
    expect(ws().query.getAll("conversation")).toEqual(["one", "two"])
    room.attach(chat("three"))
    ws().accept(init())
    expect(asked()).toEqual(["conversation:three"])
  })

  test("closing a block tells the room to stop, and first removes what it shared", async () => {
    const { room } = await entered()
    await pass(1_000)
    const leave = room.attach(chat("one"))
    room.attach(chat("two"))
    ws().say(conversation("one"))
    room.presence.setKit({ cursor: { at: 1 } })
    await pass(80)
    room.presence.setKit({ cursor: null })
    leave()
    leave()
    const sent = ws()
      .frames()
      .map(({ t, kit, block }) => [t, kit ?? block])
    expect(sent).toEqual([
      ["open", "conversation:one"],
      ["open", "conversation:two"],
      ["here", { cursor: { at: 1 }, typing: null }],
      ["here", undefined],
      ["close", "conversation:one"],
    ])
    ws().say(conversation("one"))
    await pass(60 * SECOND)
    expect(asked().filter((b) => b === "conversation:one")).toHaveLength(1)
  })

  test("a new block in place of the old one does not hear what belonged to it", async () => {
    const { room } = await entered()
    const [old, fresh] = [chat(), chat()]
    const leave = room.attach(old)
    room.attach(fresh)
    leave()
    ws().say(conversation())
    expect([old.calls, fresh.calls]).toEqual([[], ["conversation"]])
    expect(asked()).toHaveLength(2)
    expect(closed()).toHaveLength(1)
  })
})

describe("the block that did not open", () => {
  test("does not drop the connection or the others, and comes back with a growing wait", async () => {
    const { room, handle } = await entered()
    const [bad, good] = [chat("bad"), chat("good")]
    const issues = issuesOf(room)
    room.attach(bad)
    room.attach(good)
    ws().say(conversation("good"))
    const waits: number[] = []
    for (let i = 0; i < 9; i++) {
      ws().say(shut(bad.block, "unavailable"))
      const { length } = asked()
      const from = Date.now()
      while (asked().length === length) await pass(500)
      waits.push((Date.now() - from) / SECOND)
    }
    expect(waits).toEqual([1.5, 3, 6, 12, 24, 48, 90, 90, 90])
    expect(asked().filter((b) => b === good.block)).toHaveLength(1)
    expect(good.calls).toEqual(["conversation"])
    expect(handle.get().status).toEqual({ phase: "live" })
    expect([ws().closedWith, FakeSocket.all.length]).toEqual([null, 1])
    expect(issues[0]).toEqual({
      ...{ source: "conversation", conversation: "bad", code: "unavailable" },
    })
    ws().say(conversation("bad"))
    ws().say(shut(bad.block, "limited"))
    const { length } = asked()
    await pass(1_499)
    expect(asked()).toHaveLength(length)
    await pass(1)
    expect(asked()).toHaveLength(length + 1)
  })

  test.each(["not_found", "disabled"] as const)(
    "%s is final: neither time nor another connection asks again",
    async (code) => {
      const { room, ticket } = await entered()
      const [one, other] = [chat("one"), chat("two")]
      const issues = issuesOf(room)
      room.attach(one)
      room.attach(other)
      ws().say(conversation("two"))
      ws().say(shut(one.block, code))
      await pass(600 * SECOND)
      expect(asked()).toEqual(["conversation:one", "conversation:two"])
      ws().hangUp(1006)
      await pass(1_000)
      expect(ws().query.getAll("conversation")).toEqual(["two"])
      ws().accept(init())
      ws().say(conversation("two"))
      await pass(600 * SECOND)
      expect(asked()).toEqual([])
      expect(one.calls).toEqual([`shut ${code}`, "level write"])
      expect(issues).toEqual([
        { source: "conversation", conversation: "one", code },
      ])
      // Only for whoever asks again.
      ticket.mockClear()
      room.retry()
      expect(asked()).toEqual(["conversation:one"])
      ws().say(conversation("one"))
      expect(one.calls.at(-1)).toBe("conversation")
      expect(ticket).not.toHaveBeenCalled()
    },
  )

  test("trying again with the room dropped asks on the next connection", async () => {
    const { room } = await entered()
    room.attach(chat())
    ws().say(shut("conversation:chat", "not_found"))
    ws().hangUp(1006)
    room.retry()
    await pass(200)
    expect(ws().query.getAll("conversation")).toEqual(["chat"])
  })

  test("a block deleted while open is reported too", async () => {
    const { room } = await entered()
    const one = chat()
    room.attach(one)
    ws().say(conversation())
    ws().say(shut(one.block, "not_found"))
    expect(one.calls).toEqual(["conversation", "shut not_found"])
  })

  test("whoever closes the block on hearing it does not see it asked for again", async () => {
    const { room } = await entered()
    const one = chat()
    const leave = room.attach(one)
    one.onShut = leave
    ws().say(shut(one.block, "unavailable"))
    await pass(600 * SECOND)
    expect(asked()).toHaveLength(1)
    expect(closed()).toEqual([])
  })
})

describe("the unanswered request", () => {
  test("repeats after 20 s, with the same number, and waits longer each time", async () => {
    const { room } = await entered()
    const doc = new FakeDoc()
    room.attach(doc)
    const times = () => ws().docs("open").length
    await pass(20 * SECOND - 1)
    expect(times()).toBe(1)
    await pass(1)
    expect(times()).toBe(2)
    await pass(40 * SECOND - 1)
    expect(times()).toBe(2)
    await pass(1)
    expect(times()).toBe(3)
    expect(ws().docs("open").map(openingOf)).toEqual(
      Array(3).fill(expect.objectContaining({ n: 1 })),
    )
    expect(FakeSocket.all).toHaveLength(1)
  })

  test("also the one that went in the URL", async () => {
    const { grant } = waiting(chat())
    grant()
    await pass(0)
    ws().accept(init())
    await pass(20 * SECOND)
    expect(asked()).toEqual(["conversation:chat"])
  })

  test("any frame puts off the deadline, and the pong does not", async () => {
    const { room } = await entered()
    room.attach(chat())
    for (let i = 0; i < 6; i++) {
      await pass(19 * SECOND)
      ws().say({ t: "people", set: [], gone: [] })
    }
    expect(asked()).toHaveLength(1)
    await pass(10 * SECOND)
    ws().say("pong")
    await pass(10 * SECOND)
    expect(asked()).toHaveLength(2)
  })

  test("after the answer, nothing repeats", async () => {
    const { room } = await entered()
    const doc = new FakeDoc()
    room.attach(doc)
    room.attach(chat())
    ws().say(conversation())
    // For the doc, the `doc` frame is enough: the rest can take a while.
    ws().say({ t: "doc", write: true, editor: 3, gen: 1, blocked: null })
    await pass(600 * SECOND)
    expect([asked().length, ws().docs("open").length]).toEqual([1, 1])
  })
})

describe("whoever opens and closes fast", () => {
  test("leaving between the URL and the entry tells the room to stop on entering", async () => {
    const { leaves, grant } = waiting(chat("one"), chat("two"))
    grant()
    await pass(0)
    leaves[0]?.()
    expect(closed()).toEqual([])
    ws().accept(init())
    expect(closed()).toEqual(["conversation:one"])
    expect(asked()).toEqual([])
    ws().hangUp(1006)
    await pass(200)
    expect(ws().query.getAll("conversation")).toEqual(["two"])
    ws().accept(init())
    expect(closed()).toEqual([])
  })

  test("leaving before the ticket means it is never asked for", async () => {
    const { leaves, grant } = waiting(chat("one"), chat("two"))
    leaves[0]?.()
    grant()
    await pass(0)
    expect(ws().query.getAll("conversation")).toEqual(["two"])
  })

  test("leaving and coming back between the URL and the entry asks again", async () => {
    const { leaves, room, grant } = waiting(new FakeDoc())
    grant()
    await pass(0)
    leaves[0]?.()
    const fresh = new FakeDoc()
    fresh.n = 2
    room.attach(fresh)
    ws().accept(init())
    expect(closed()).toEqual([])
    expect(ws().docs("open").map(openingOf)).toMatchObject([{ n: 2 }])
  })

  test("a room closed in the middle of the ticket and opened again only uses the second one", async () => {
    const { client, handle, ticket, grant } = waiting()
    client.close()
    handle.subscribe(() => {})
    expect(ticket).toHaveBeenCalledTimes(2)
    grant()
    await pass(0)
    expect(FakeSocket.all).toHaveLength(1)
    ws().accept(init())
    expect(handle.get().status).toEqual({ phase: "live" })
  })

  test("trying again in the middle of a ticket request does not ask for another", async () => {
    const { client, room, ticket, grant } = waiting(chat())
    client.retry()
    room.retry()
    expect(ticket).toHaveBeenCalledTimes(1)
    grant()
    await pass(0)
    room.retry()
    ws().accept(init())
    room.retry()
    expect([ticket.mock.calls.length, asked()]).toEqual([1, []])
  })

  test("what a dropped connection still says reaches nobody", async () => {
    const { client, room, handle } = await entered()
    const one = chat()
    room.attach(one)
    const old = ws()
    client.close()
    old.say(conversation())
    old.hangUp(Close.forbidden)
    expect(one.calls).not.toContain("conversation")
    expect(handle.get().status).toEqual({ phase: "connecting" })
  })
})

test("whoever goes fast through many conversations opens the last one, and none comes back refused", async () => {
  const { room } = await entered()
  const issues = issuesOf(room)
  // Like the room: 16 conversations on one connection.
  const open = new Set<unknown>()
  let read = 0
  const serve = () => {
    const frames = ws().frames()
    for (const { t, block } of frames.slice(read)) {
      if (t === "close") open.delete(block)
      if (t !== "open") continue
      const isFull = open.size >= 16
      if (!isFull) open.add(block)
      const name = String(block).replace("conversation:", "")
      ws().say(
        isFull ? { t: "shut", block, code: "limited" } : conversation(name),
      )
    }
    read = frames.length
  }
  const kept = conversationIn(room, "kept")
  kept.subscribe(() => {})
  serve()
  let leave = () => {}
  for (let i = 0; i < 25; i++) {
    leave()
    leave = conversationIn(room, `c${i}`).subscribe(() => {})
    serve()
    await pass(100)
  }
  expect(issues).toEqual([])
  for (const one of [kept, conversationIn(room, "c24")])
    expect(one.get()).toMatchObject({ isLoading: false, error: null })
  expect(open.size).toBe(16)
  await pass(10_000)
  serve()
  expect([...open]).toEqual(["conversation:kept", "conversation:c24"])
})

describe("the room that stops", () => {
  test("tells the blocks, and whoever arrives later knows it too", async () => {
    const { room, ticket } = await entered()
    const [one, late] = [chat("one"), chat("two")]
    room.attach(one)
    ticket.mockRejectedValue(new TicketError("not_found"))
    ws().hangUp(Close.kicked)
    await pass(3_000)
    expect(one.calls).toEqual(["dropped", "ended not_found"])
    room.attach(late)
    expect(late.calls).toEqual(["ended not_found"])
    await pass(600 * SECOND)
    expect(asked()).toEqual(["conversation:one"])
  })

  test("an old app only drops: what is missing goes when the page reloads", async () => {
    const { room } = await entered()
    const [one, late, gone] = [chat("one"), chat("two"), chat("three")]
    room.attach(one)
    room.attach(gone)
    ws().say(shut(gone.block, "not_found"))
    ws().hangUp(Close.outdated)
    room.attach(late)
    expect([one.calls, late.calls]).toEqual([["dropped"], ["dropped"]])
    expect(gone.calls).toEqual(["shut not_found"])
  })

  test("reopened, it brings the blocks back, even the one that did not exist", async () => {
    const { room } = await entered()
    const [one, two] = [chat("one"), chat("two")]
    room.attach(one)
    room.attach(two)
    ws().say(shut(two.block, "not_found"))
    ws().hangUp(Close.forbidden)
    room.retry()
    await pass(0)
    expect(ws().query.getAll("conversation")).toEqual(["one", "two"])
  })
})

describe("whose fault it is", () => {
  const twoBlocks = async () => {
    const { client, room } = await entered()
    const [one, two] = [chat("one"), chat("two")]
    room.attach(one)
    const leave = room.attach(two)
    one.calls.length = two.calls.length = 0
    return { client, room, one, two, leave }
  }

  test.each(["bad_message", "too_big"] as const)(
    "on a %s, it is the last block that sent something, before everything stops",
    async (code) => {
      const { room, one, two } = await twoBlocks()
      room.sendAs(one, "1")
      room.sendAs(two, "2")
      // Presence, an event and a request belong to the client, which checks what it sends.
      room.share({ x: 1 })
      room.broadcast("hi")
      await pass(80)
      ws().hangUp(Close[code])
      expect(one.calls).toEqual([`ended ${code}`])
      expect(two.calls).toEqual(["blamed", `ended ${code}`])
    },
  )

  test("nobody's, if the last sender already left, or if it was on another connection", async () => {
    const { room, one, two, leave } = await twoBlocks()
    room.sendAs(one, "1")
    room.sendAs(two, "2")
    leave()
    ws().hangUp(Close.bad_message)
    expect([one.calls, two.calls]).toEqual([["ended bad_message"], []])
    room.retry()
    await pass(0)
    ws().accept(init())
    room.sendAs(one, "3")
    ws().hangUp(1006)
    await pass(200)
    ws().accept(init())
    room.sendAs(one, "4")
    room.close()
    room.open()
    await pass(0)
    ws().hangUp(Close.bad_message)
    expect(one.calls).not.toContain("blamed")
  })

  test("nobody's in the other closes", async () => {
    const { room, one } = await twoBlocks()
    for (const code of ["limited", "kicked", "outdated"] as const) {
      room.sendAs(one, "1")
      ws().hangUp(Close[code])
      await pass(10_000)
      if (code !== "outdated") ws().accept(init())
    }
    expect(one.calls).not.toContain("blamed")
  })

  test("whoever closes everything on hearing of the blame does not see the room stop later", async () => {
    const { client, room, two } = await twoBlocks()
    const issues = issuesOf(room)
    vi.spyOn(two, "blamed").mockImplementation(() => client.close())
    room.sendAs(two, "2")
    ws().hangUp(Close.bad_message)
    expect(room.get().status).toEqual({ phase: "connecting" })
    expect([issues, vi.getTimerCount()]).toEqual([[], 0])
  })

  test("a block that closes when blamed does not get in the way of the others", async () => {
    const { room, one, two, leave } = await twoBlocks()
    vi.spyOn(two, "blamed").mockImplementation(leave)
    room.sendAs(two, "2")
    ws().hangUp(Close.bad_message)
    expect(one.calls).toEqual(["ended bad_message"])
    expect(two.calls).toEqual([])
    expect(room.isStopped).toBe(true)
  })
})
