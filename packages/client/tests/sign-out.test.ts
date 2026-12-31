// @vitest-environment jsdom
import { Close, DOC } from "@netunolabs/relay-contract"
import { IDBFactory } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  conversationIn,
  type RelayClient,
  type RelayIssue,
  type Ticket,
  TicketError,
} from "../src/index.ts"
import { SavedPosts } from "../src/saved-posts.ts"
import { FakeSocket } from "./fake-socket.ts"
import {
  clientOf,
  init,
  message,
  pass,
  ROOM,
  setUp,
  tearDown,
} from "./fixtures.ts"

// The message between tabs does not run on the fake clock.
const { setImmediate: soon } = globalThis
const news = async () => {
  for (let i = 0; i < 5; i++) await new Promise((done) => soon(done))
}

const fixes: (() => void)[] = []

/** Even naming this throws, as in a browser that blocks it. */
function breaks(name: "localStorage" | "BroadcastChannel") {
  const real = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() {
      throw new DOMException("blocked", "SecurityError")
    },
  })
  fixes.push(() => real && Object.defineProperty(globalThis, name, real))
}

beforeEach(() => {
  localStorage.clear()
  setUp()
})
afterEach(() => {
  tearDown()
  for (const fix of fixes.splice(0)) fix()
})

const keys = () => Object.keys(localStorage)
/** Only the marks of whoever signed out, which do not say whose they are. */
const marks = () => keys().filter((k) => k.startsWith("realtime1:epoch:"))

/** A tab with an open conversation. */
async function tab(person = "user:ana", id = ROOM, name = "chat") {
  const { client, ticket } = clientOf({ person })
  const { it: room } = client.room(id)
  const issues: RelayIssue[] = []
  room.onIssue.add((issue) => issues.push(issue))
  const handle = conversationIn(room, name)
  const leave = handle.subscribe(() => {})
  await pass(0)
  const ws = FakeSocket.current
  ws.accept(init())
  ws.say({
    t: "conversation",
    conversation: name,
    messages: [message(1)],
    answering: [],
  })
  const { it: conversation } = handle
  return { client, ticket, room, handle, conversation, ws, issues, leave }
}

type Tab = Awaited<ReturnType<typeof tab>>

const OUT = { phase: "closed", reason: "signed_out" }

function expectOut({ room, handle, ws, issues }: Tab) {
  expect(room.get()).toMatchObject({
    ...{ status: OUT, others: [], people: [] },
    me: { id: "user:ana", name: null, level: null },
  })
  expect(room.get().me.presence).toEqual({})
  expect(handle.get()).toMatchObject({
    messages: [],
    outgoing: [],
    answering: [],
  })
  expect(ws.closedWith).toBe(1000)
  expect(issues).toEqual([{ source: "room", code: "signed_out" }])
}

/** Everything a screen can still try after the person signs out. */
async function poke({ client, room, conversation, handle, leave }: Tab) {
  const id = conversation.post({ text: "late" })
  if (id) conversation.retry(id)
  room.share({ x: 1 })
  expect(room.broadcast("hi")).toBe(false)
  room.retry()
  client.retry()
  window.dispatchEvent(new Event("online"))
  await pass(600_000)
  leave()
  await pass(10_000)
  handle.subscribe(() => {})
  await pass(10_000)
}

test("it deletes what belongs to the person, and only theirs, with names that look alike", async () => {
  const people = [
    "user:ana",
    "user:ana2",
    "user:an",
    "user:ana:wiki",
    "USER:ana",
    "user%3Aana",
  ]
  const own: string[] = []
  for (const person of people)
    for (const [id, name] of [
      [ROOM, "chat"],
      [ROOM, "chat:2"],
      ["ana", "user:ana"],
    ] as const) {
      const { conversation, client } = await tab(person, id, name)
      const before = new Set(keys())
      conversation.post({ text: person })
      if (person === "user:ana")
        own.push(...keys().filter((k) => !before.has(k)))
      client.close()
    }
  localStorage.setItem("from another app", "stays")
  localStorage.setItem("realtime1:user%3Aana", "stays")
  const before = keys()
  expect([own.length, before.length]).toEqual([3, 20])
  await clientOf({ person: "user:ana" }).client.signOut()
  expect(marks()).toHaveLength(1)
  expect(marks()[0]).not.toContain("ana")
  const left = keys().filter((k) => !marks().includes(k))
  expect(left.sort()).toEqual(before.filter((k) => !own.includes(k)).sort())
})

test("this tab closes at once, keeps nothing, and nothing comes back later", async () => {
  const one = await tab()
  one.conversation.post({ text: "secret" })
  one.room.share({ block: "b1" })
  one.ticket.mockClear()
  const leaving = one.client.signOut()
  expectOut(one)
  await leaving
  expect(keys()).toEqual(marks())
  await poke(one)
  expect(keys()).toEqual(marks())
  expect(one.ticket).not.toHaveBeenCalled()
  expect(one.room.get().status).toEqual(OUT)
  await one.client.signOut()
  expect(marks()).toHaveLength(1)
})

test("the other tab stops writing at once, even before the message, and then closes", async () => {
  const [one, two] = [await tab(), await tab()]
  const stranger = await tab("user:bruno")
  two.conversation.post({ text: "on its way" })
  two.ticket.mockClear()
  const leaving = one.client.signOut()
  two.conversation.post({ text: "late" })
  two.ws.hangUp(1006)
  await leaving
  expect(keys()).toEqual(marks())
  expect(two.conversation.get().outgoing.at(-1)?.isKept).toBe(false)
  await news()
  expect(two.room.get().status).toEqual(OUT)
  expect(two.conversation.get()).toMatchObject({ messages: [], outgoing: [] })
  expect(two.issues).toEqual([{ source: "room", code: "signed_out" }])
  await poke(two)
  expect(keys()).toEqual(marks())
  expect(two.ticket).not.toHaveBeenCalled()
  expect(stranger.room.get().status).toEqual({ phase: "live" })
  stranger.conversation.post({ text: "I go on" })
  expect(keys()).toHaveLength(2)
})

test("a ticket already on its way opens nothing any more", async () => {
  const held = Promise.withResolvers<Ticket>()
  const { client } = clientOf({ ticket: () => held.promise })
  const handle = client.room(ROOM)
  handle.subscribe(() => {})
  await client.signOut()
  held.resolve({ ticket: "t", url: "wss://p.test", room: ROOM, level: "write" })
  await pass(60_000)
  expect(FakeSocket.all).toHaveLength(0)
  expect(handle.get().status).toEqual(OUT)
})

test("in a room that had already stopped, what was on the screen goes away too", async () => {
  const one = await tab()
  one.ws.hangUp(Close.forbidden)
  expect(one.conversation.get().messages).toHaveLength(1)
  await one.client.signOut()
  expect(one.room.get().status).toEqual(OUT)
  expect(one.conversation.get().messages).toEqual([])
})

test("in a room already closed, what it showed also leaves the memory", async () => {
  const one = await tab()
  one.conversation.post({ text: "secret" })
  one.leave()
  await pass(10_000)
  expect(conversationIn(one.room, "chat").get().messages).toHaveLength(1)
  await one.client.signOut()
  const { messages, outgoing } = conversationIn(one.room, "chat").get()
  expect([messages, outgoing, keys()]).toEqual([[], [], marks()])
})

const lostBy = async (one: Tab) => {
  one.ticket.mockRejectedValue(new TicketError("not_found"))
  one.ws.hangUp(Close.kicked)
  await pass(3_000)
}

test.each([
  ["the person signs out", (one: Tab) => one.client.signOut()],
  ["the person loses access", lostBy],
])(
  "when %s, a conversation already closed forgets too, with the room still open",
  async (_, end) => {
    const one = await tab()
    const release = one.client.room(ROOM).subscribe(() => {})
    one.leave()
    await pass(10_000)
    expect(one.room.get().status.phase).toBe("live")
    expect(conversationIn(one.room, "chat").get().messages).toHaveLength(1)
    await end(one)
    expect(one.room.get().status.phase).toBe("closed")
    expect(conversationIn(one.room, "chat").get().messages).toEqual([])
    release()
  },
)

test("a page the back button brings from the cache finds out about the sign-out", async () => {
  const one = await tab()
  // While kept, it hears neither the channel nor `storage`.
  const { BroadcastChannel: real } = globalThis
  vi.stubGlobal("BroadcastChannel", undefined)
  await clientOf().client.signOut()
  vi.stubGlobal("BroadcastChannel", real)
  await news()
  expect(one.room.get().status.phase).toBe("live")
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
  expectOut(one)
})

test("what has not been deleted yet is no longer read", () => {
  const { vault } = clientOf().client
  const saved = new SavedPosts(vault, ROOM, "chat")
  const post = { id: "p1", parts: [], to: [], at: 1 }
  expect(saved.put({ ...post, parts: [{ type: "text", text: "one" }] })).toBe(
    true,
  )
  expect(saved.all()).toHaveLength(1)
  vault.seal()
  expect(saved.all()).toEqual([])
})

describe("the browser databases", () => {
  const made = (disk: IDBFactory, name: string) =>
    new Promise<void>((done) => {
      const request = disk.open(name)
      request.onsuccess = () => {
        request.result.close()
        done()
      }
    })
  const names = async (disk: IDBFactory) =>
    (await disk.databases()).map(({ name }) => name)

  /** An empty browser. `fake-indexeddb` runs on the real clock. */
  const browser = () => {
    vi.useRealTimers()
    const disk = new IDBFactory()
    vi.stubGlobal("indexedDB", disk)
    return disk
  }

  test("where they cannot be listed, it deletes those of the rooms this tab opened, closed ones too", async () => {
    const disk = browser()
    const { client } = clientOf()
    const { it: room } = client.room(ROOM)
    const state = { get: () => ({}), subscribe: () => () => {} }
    const block = { ...state, isStopped: false, open() {}, close() {} }
    room.handleOf(DOC, () => block)
    await made(disk, client.vault.name(ROOM, DOC))
    await made(disk, "from another app")
    const list = vi
      .spyOn(disk, "databases")
      .mockRejectedValue(new Error("not available"))
    await client.signOut()
    list.mockRestore()
    expect(await names(disk)).toEqual(["from another app"])
  })

  test("one that a write on its way recreates goes away too", async () => {
    const disk = browser()
    const { client } = clientOf()
    const late = client.vault.name(ROOM, DOC)
    await made(disk, client.vault.name(ROOM, "other"))
    const list = disk.databases.bind(disk)
    vi.spyOn(disk, "databases").mockImplementationOnce(async () => {
      const all = await list()
      await made(disk, late)
      return all
    })
    await client.signOut()
    expect(await names(disk)).toEqual([])
  })
})

describe("whoever signs in again", () => {
  const works = async (client: RelayClient) => {
    const { it: room } = client.room(ROOM)
    const handle = conversationIn(room, "chat")
    handle.subscribe(() => {})
    await pass(0)
    FakeSocket.current.accept(init())
    const id = handle.it.post({ text: "back again" })
    await news()
    expect(room.get().status).toEqual({ phase: "live" })
    expect(handle.get().outgoing).toMatchObject([{ id, isKept: true }])
    expect(keys()).toHaveLength(2)
  }

  test("with a new client, opens, keeps, and does not hear the previous sign-out", async () => {
    const one = await tab()
    await one.client.signOut()
    await works(clientOf().client)
    expect(one.room.get().status).toEqual(OUT)
  })

  test("with a client created during the sign-out, too", async () => {
    const one = await tab()
    const leaving = one.client.signOut()
    const { client } = clientOf()
    client.vault.watch()
    const late = new BroadcastChannel(marks()[0] ?? "")
    late.postMessage(localStorage.getItem(marks()[0] ?? ""))
    await leaving
    await news()
    late.close()
    await works(client)
  })

  test("and can sign out again: the second sign-out counts for the tabs of the second sign-in", async () => {
    await (await tab()).client.signOut()
    const [one, two] = [await tab(), await tab()]
    await one.client.signOut()
    await news()
    expect(two.room.get().status).toEqual(OUT)
    expect(marks().map((k) => localStorage.getItem(k))).toEqual(["2"])
  })

  test("signing out in a tab that already knew of a sign-out counts for whoever signed in again", async () => {
    const [one, two] = [await tab(), await tab()]
    await one.client.signOut()
    await news()
    expect(two.room.get().status).toEqual(OUT)
    const again = await tab()
    await two.client.signOut()
    await news()
    again.conversation.post({ text: "secret" })
    expect(again.room.get().status).toEqual(OUT)
    expect(keys()).toEqual(marks())
  })

  test("an old client that never opened anything does not open later", async () => {
    const { client, ticket } = clientOf()
    await (await tab()).client.signOut()
    client.room(ROOM).subscribe(() => {})
    await pass(60_000)
    expect(client.room(ROOM).get().status).toEqual(OUT)
    expect(ticket).not.toHaveBeenCalled()
  })
})

describe("in a browser that blocks what is used here", () => {
  test("without localStorage, the channel tells the other tab", async () => {
    breaks("localStorage")
    const [one, two] = [await tab(), await tab()]
    two.conversation.post({ text: "one" })
    await one.client.signOut()
    expectOut(one)
    await news()
    expectOut(two)
    await poke(two)
    expect(two.room.get().status).toEqual(OUT)
  })

  test("without the channel, the other tab stops writing at once, and closes when it learns of the mark", async () => {
    breaks("BroadcastChannel")
    const [one, two] = [await tab(), await tab()]
    await one.client.signOut()
    expectOut(one)
    two.conversation.post({ text: "late" })
    expect(keys()).toEqual(marks())
    window.dispatchEvent(new StorageEvent("storage", { key: marks()[0] }))
    expectOut(two)
  })

  test("without either of them, at least this tab closes and does not come back", async () => {
    breaks("localStorage")
    breaks("BroadcastChannel")
    const one = await tab()
    one.conversation.post({ text: "one" })
    await one.client.signOut()
    expectOut(one)
    await poke(one)
    expect(one.room.get().status).toEqual(OUT)
  })
})
