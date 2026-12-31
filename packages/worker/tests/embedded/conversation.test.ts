import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Archive } from "../../src/archive/archive.ts"
import {
  AGENT,
  ConversationTab,
  stateOf,
  textOf,
} from "../conversation-peer.ts"
import {
  CHAT,
  CHAT_BLOCK,
  expire,
  inConversation,
  internal,
  mockApi,
  reconfigure,
  room,
  sayAs,
  until,
  wait,
} from "../harness.ts"
import { delivered, keptOf } from "./shelf.ts"

beforeEach(() => {
  mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const ANA = "user:ana"

const cool = (name: string) =>
  until(async () => (await expire(name)).expired, "cold")

/** Sends through the API the messages `t1` to `t<count>`, with the ids `m1` to `m<count>`. */
async function say(name: string, count: number) {
  for (let i = 1; i <= count; i++)
    expect((await sayAs(name, `t${i}`, { id: `m${i}` })).status).toBe(200)
  await delivered(name)
}

const history = async (name: string, asked: object = {}) => {
  const res = await internal(name, "history", { conversation: CHAT, ...asked })
  const body = (await res.json()) as { messages?: { parts: [] }[] }
  return {
    status: res.status,
    texts: body.messages?.map((m) => textOf(m.parts)),
    body,
  }
}

describe("a conversation", () => {
  test("goes cold and comes back from the archive with the text, the order and the authors", async () => {
    const name = room()
    const ana = await ConversationTab.open(name, ANA)
    ana.post("hello", "m1")
    await ana.posted("m1")
    await sayAs(name, "from the agent", { id: "m2" })
    await delivered(name)
    ana.ws.close(1000)
    await cool(name)
    const bruno = await ConversationTab.open(name, "user:bruno")
    expect(bruno.list).toMatchObject([
      { id: "m1", seq: 1, actor: ANA, by: null },
      { id: "m2", seq: 2, actor: AGENT, by: ANA },
    ])
    expect(bruno.texts).toEqual(["hello", "from the agent"])
    bruno.post("more")
    await until(async () => (await keptOf(name)).last === 3, "goes on")
  })

  test("comes back with the last 50, and an old one repeated does not get in again", async () => {
    const name = room()
    await say(name, 60)
    await cool(name)
    const ana = await ConversationTab.open(name, ANA)
    expect(ana.texts).toHaveLength(50)
    expect([ana.texts[0], ana.texts.at(-1)]).toEqual(["t11", "t60"])
    expect(await (await sayAs(name, "t1", { id: "m1" })).json()).toMatchObject({
      ...{ seq: 1, repeated: true },
    })
    expect((await keptOf(name)).last).toBe(60)
  })
})

describe("the agents of a conversation", () => {
  const setAgents = (name: string, agents: string[]) =>
    internal(name, "agents", { conversation: CHAT, agents })

  test("stay in the archive, and the conversation still calls them when it comes back", async () => {
    const name = room()
    expect((await setAgents(name, [AGENT])).status).toBe(200)
    expect((await keptOf(name)).agents).toEqual([AGENT])
    await cool(name)
    const ana = await ConversationTab.open(name, ANA)
    ana.post("hi", "m1")
    await until(() => ana.list.length, "posted")
    expect(ana.list[0]).toMatchObject({ to: [AGENT] })
  })

  test("do not change in the room if the archive did not keep them", async () => {
    const name = room()
    await setAgents(name, [AGENT])
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(Archive.prototype, "setAgents").mockImplementation(() => {
      throw new Error("debug fault")
    })
    const res = await setAgents(name, [])
    expect([res.status, await res.json()]).toEqual([
      503,
      { code: "unavailable" },
    ])
    expect(
      await inConversation(name, (conversation) =>
        Reflect.get(conversation, "agents"),
      ),
    ).toEqual([AGENT])
  })
})

describe("the old messages, through the `history` call", () => {
  test("come in order, before a number and up to as many as asked for", async () => {
    const name = room()
    await say(name, 5)
    expect((await history(name)).texts).toEqual(["t1", "t2", "t3", "t4", "t5"])
    expect((await history(name, { max: 2 })).texts).toEqual(["t4", "t5"])
    expect((await history(name, { before: 4, max: 2 })).texts).toEqual([
      ...["t2", "t3"],
    ])
    expect((await history(name)).body.messages?.[0]).toMatchObject({
      ...{ id: "m1", seq: 1, actor: AGENT, by: ANA, status: "done" },
    })
  })

  test("come out also with the room cold, without waking the conversation", async () => {
    const name = room()
    await say(name, 2)
    await cool(name)
    expect((await history(name)).texts).toEqual(["t1", "t2"])
    const { blocks } = await (await internal(name, "info")).json<{
      blocks: object
    }>()
    expect(blocks).toEqual({})
  })

  test("include the one the room has just saved", async () => {
    const name = room()
    await say(name, 1)
    await sayAs(name, "now")
    expect((await history(name)).texts).toEqual(["t1", "now"])
  })

  test("include those the archive refuses, without repeating or skipping any", async () => {
    const name = room()
    await say(name, 3)
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const sync = vi.spyOn(Archive.prototype, "sync").mockImplementation(() => {
      throw new Error("debug fault")
    })
    for (const text of ["t4", "t5", "t6"]) await sayAs(name, text)
    const all = ["t1", "t2", "t3", "t4", "t5", "t6"]
    expect((await history(name)).texts).toEqual(all)
    expect((await history(name, { max: 4 })).texts).toEqual(all.slice(2))
    expect((await history(name, { max: 2 })).texts).toEqual(all.slice(4))
    expect((await history(name, { before: 5 })).texts).toEqual(all.slice(0, 4))
    expect((await history(name, { before: 3 })).texts).toEqual(all.slice(0, 2))
    sync.mockRestore()
    await delivered(name)
    expect((await history(name)).texts).toEqual(all)
  })

  test("if those still to be delivered do not fit, stop at them instead of skipping one", async () => {
    const name = room()
    await say(name, 1)
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(Archive.prototype, "sync").mockImplementation(() => {
      throw new Error("debug fault")
    })
    const long = "x".repeat(49_000)
    for (let i = 0; i < 90; i++) await sayAs(name, `${long}${i}`)
    const { texts = [] } = await history(name, { max: 200 })
    expect(texts.at(-1)).toBe(`${long}89`)
    expect(texts.length).toBeLessThan(90)
    expect(texts.length).toBeGreaterThan(70)
    expect(texts[0]).toBe(`${long}${90 - texts.length}`)
  })

  test("of an empty or deleted conversation are none, and an invalid request is refused", async () => {
    const name = room()
    expect(await history(name)).toMatchObject({ status: 200, texts: [] })
    await say(name, 1)
    await internal(name, "erase", { block: CHAT_BLOCK })
    expect(await history(name)).toMatchObject({ status: 200, texts: [] })
    for (const bad of [{ conversation: "a b" }, { max: 0 }, { max: 201 }])
      expect((await history(name, bad)).status).toBe(400)
  })
})

describe("with the archive down", () => {
  test("nothing is lost: the room keeps, insists and delivers in order", async () => {
    const name = room()
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {})
    const sync = vi.spyOn(Archive.prototype, "sync").mockImplementation(() => {
      throw new Error("debug fault")
    })
    const ana = await ConversationTab.open(name, ANA)
    ana.post("one", "m1")
    await ana.posted("m1")
    const tried = () =>
      inConversation(name, ({ outbox }) => outbox.attempts > 0)
    await until(tried, "a failure")
    ana.post("two", "m2")
    await ana.posted("m2")
    expect((await keptOf(name)).last).toBe(0)
    const said = warned.mock.calls.map(([line]) => JSON.parse(line))
    expect(said.find((line) => line.room === name)).toMatchObject({
      ...{ ev: "outbox-retry", reason: "Error: debug fault", attempts: 1 },
    })
    sync.mockRestore()
    await delivered(name)
    const { last, rows } = await keptOf(name)
    expect([last, rows.length]).toEqual([2, 2])
    expect(ana.closed).toBeNull()
  })

  test("the conversation does not open empty by mistake, and opens when the archive is back", async () => {
    const name = room()
    await say(name, 1)
    await cool(name)
    vi.spyOn(console, "error").mockImplementation(() => {})
    const state = vi
      .spyOn(Archive.prototype, "state")
      .mockImplementation(() => {
        throw new Error("debug fault")
      })
    const ana = await ConversationTab.open(name, ANA)
    expect(ana.of("shut")).toMatchObject([{ code: "unavailable" }])
    state.mockRestore()
    await wait(1_050)
    ana.send({ t: "open", block: CHAT_BLOCK })
    await until(() => ana.texts.length, "open")
    expect(ana.texts).toEqual(["t1"])
  })
})

test("a hot room that the relay stopped keeping holds what is missing, and delivers when it comes back", async () => {
  const name = room()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const ana = await ConversationTab.open(name, ANA)
  await reconfigure(name, { UPSTREAM: "none" })
  ana.post("stays", "m1")
  await ana.posted("m1")
  expect(await expire(name)).toEqual({ expired: false, pending: 1 })
  expect(
    (await ConversationTab.open(name, "user:bruno")).of("shut"),
  ).toMatchObject([{ code: "disabled" }])
  await reconfigure(name, {})
  await until(async () => (await expire(name)).pending === 0, "delivered")
  expect((await keptOf(name)).last).toBe(1)
})

test("a room does not see what the archive of another has", async () => {
  const [one, other] = [room(), room()]
  await say(one, 1)
  expect((await stateOf(other)).messages).toEqual([])
  expect((await history(other)).texts).toEqual([])
  expect(await keptOf(other)).toMatchObject({ last: 0, rows: [] })
})
