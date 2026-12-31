import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import {
  type Block,
  Close,
  conversationBlock,
  DOC,
  packDoc,
  readDoc,
} from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { Tab, textOf } from "./conversation-peer.ts"
import { DocPeer, limits, roomText, snapshotIn } from "./doc-peer.ts"
import {
  CHAT,
  CHAT_BLOCK,
  type FakeApi,
  infoOf,
  inside,
  internal,
  kick,
  mockApi,
  sayAs,
  stubOf,
  tweakConversation,
  until,
  wait,
  wiki,
} from "./harness.ts"
import { calls, DOC_QUERY, onLoad, opening, RawTab, saved } from "./raw-tab.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const ANA = "user:ana"
const BRUNO = "user:bruno"
const PLAN = "plan"
const PLAN_BLOCK = conversationBlock(PLAN)
const BAD_MESSAGE = { code: Close.bad_message, reason: "bad message" }

const shutFrame = (block: Block, code: string) => ({ t: "shut", block, code })
const membersIn = async (name: string) =>
  Object.fromEntries(
    Object.entries((await infoOf(name)).blocks).map(([k, b]) => [k, b.members]),
  )
const askedBy = (name: string) =>
  api.asked.filter((a) => a.room === name).map((a) => a.block)

describe("a room with presence only", () => {
  /** They enter, share, broadcast, and the room goes through everything it does on its own. */
  async function visit(name: string) {
    const ana = await Tab.open(name, ANA)
    const bruno = await Tab.open(name, BRUNO, { level: "read" })
    bruno.send({ t: "here", state: { reading: true } })
    ana.send({ t: "here", state: [1, 2] })
    ana.send({ t: "event", event: "hi" })
    await until(() => bruno.of("event").length, "event")
    const seen = (tab: Tab, state: unknown) =>
      tab
        .of("people")
        .some((f) => JSON.stringify(f.set).includes(JSON.stringify(state)))
    await until(() => seen(ana, { reading: true }), "bruno here")
    await until(() => seen(bruno, [1, 2]), "ana here")
    await runDurableObjectAlarm(stubOf(name))
    const event = await internal(name, "event", { event: "from the API" })
    expect(await event.json()).toEqual({ ok: true })
    await until(() => ana.of("event").length, "event from the API")
    return { ana, bruno }
  }

  test("never calls the API, from the first one to enter to the last one to leave", async () => {
    const name = wiki()
    const seen = calls(api, name)
    const { ana, bruno } = await visit(name)
    const kicked = await (await kick(name, BRUNO)).json()
    expect(kicked).toEqual({ rooms: 1, closed: 1 })
    await bruno.out()
    ana.ws.close(1000)
    await until(async () => !(await infoOf(name)).connections, "empty")
    await runDurableObjectAlarm(stubOf(name))
    expect(await (await internal(name, "expire")).json()).toMatchObject({
      pending: 0,
    })
    expect(seen).toEqual([])
    expect((await infoOf(name)).blocks).toEqual({})
  })

  test.each<[string, () => Promise<Response>]>([
    ["down", () => Promise.reject(new Error("network"))],
    ["silent", () => new Promise(() => {})],
  ])("works in full with the API %s", async (_, answer) => {
    api.handle = answer
    const { ana, bruno } = await visit(wiki())
    expect([ana.closed, bruno.closed]).toEqual([null, null])
  })

  test("enters at once, even with a block in the URL that never arrives", async () => {
    const name = wiki()
    api.handle = () => new Promise(() => {})
    const ana = await RawTab.enter(
      name,
      ANA,
      `${DOC_QUERY}&conversation=${CHAT}`,
    )
    const bruno = await RawTab.enter(name, BRUNO)
    ana.send({ t: "event", event: "hi" })
    await until(() => bruno.of("event").length, "event")
    expect(ana.of("init")).toHaveLength(1)
    expect(ana.closed).toBeNull()
  })
})

describe("doc and conversation on the same connection", () => {
  test("open together from the URL, with one request to the API per block", async () => {
    const name = wiki()
    api.fill(name, CHAT_BLOCK, saved(2))
    const query = `${DOC_QUERY}&conversation=${CHAT}&conversation=${PLAN}`
    const ana = await RawTab.enter(name, ANA, query)
    await until(() => ana.opened.length === 2, "conversations")
    await until(() => ana.binary.length === 2, "doc")
    expect(ana.frames[0]?.t).toBe("init")
    expect(ana.of("doc")).toMatchObject([{ write: true, blocked: null }])
    expect(ana.binary.map((m) => [m.t, m.n])).toEqual([
      ["all", 1],
      ["ask", 0],
    ])
    const chat = ana.of("conversation").find((f) => f.conversation === CHAT)
    expect(chat?.messages).toMatchObject([{ id: "m0" }, { id: "m1" }])
    expect(askedBy(name).sort()).toEqual([CHAT_BLOCK, PLAN_BLOCK, DOC])
    expect(await infoOf(name)).toMatchObject({ connections: 1 })
    expect(await membersIn(name)).toEqual({
      ...{ [DOC]: 1, [CHAT_BLOCK]: 1, [PLAN_BLOCK]: 1 },
    })
  })

  test("a frame only goes to those who opened the block, even if the number of people matches", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
    const bia = await RawTab.enter(name, "user:bia")
    await runInDurableObject(stubOf(name), (o: DurableObject, state) => {
      const [hers] = state.getWebSockets(ANA)
      if (!hers) throw new Error("ana is gone")
      const left = { send() {} } as unknown as WebSocket
      const some = new Map([
        [hers, "a"],
        [left, "b"],
      ] as const)
      const door = o as unknown as {
        tellSome(to: typeof some, f: string): void
      }
      door.tellSome(some, JSON.stringify({ t: "secret" }))
    })
    await until(() => ana.of("secret").length, "secret")
    await bia.settled()
    expect(bia.of("secret")).toEqual([])
  })

  test("both can be written to, each is delivered on its own, and closing one does not touch the other", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, ANA)
    const bia = await DocPeer.join(name, "user:bia")
    const post = (id: string, said: string) =>
      ana.send(
        JSON.stringify({
          ...{ t: "post", conversation: CHAT, id },
          parts: [{ type: "text", text: said }],
        }),
      )
    const posted = (id: string) =>
      until(() => ana.json.some((f) => f.t === "posted" && f.id === id), id)
    ana.send(JSON.stringify({ t: "open", block: CHAT_BLOCK }))
    await until(
      () => ana.json.some((f) => f.t === "conversation"),
      "conversation",
    )
    ana.type("in the doc")
    post("a", "in the conversation")
    await Promise.all([ana.saved(), posted("a"), bia.shows("in the doc")])
    expect(await infoOf(name)).toMatchObject({ connections: 2 })
    expect(await membersIn(name)).toEqual({ [DOC]: 2, [CHAT_BLOCK]: 1 })
    expect(bia.json.filter((f) => f.t === "message")).toEqual([])

    ana.send(JSON.stringify({ t: "close", block: DOC }))
    post("b", "still here")
    await posted("b")
    bia.type("!")
    await bia.saved()
    expect(await membersIn(name)).toEqual({ [DOC]: 1, [CHAT_BLOCK]: 1 })
    expect([ana.text, ana.closed]).toEqual(["in the doc", null])
    await until(
      () => api.log(name, CHAT_BLOCK).length === 2,
      "conversation delivered",
    )
    expect(api.texts(name, CHAT_BLOCK)).toEqual([
      "in the conversation",
      "still here",
    ])
    expect(await roomText(name)).toBe("in the doc!")
    const kinds = () => new Set(api.log(name, DOC).map((e) => e.kind))
    await until(() => kinds().has("update"), "doc delivered")
    expect([...kinds()]).toEqual(["update"])
  })
})

describe("a block that does not open", () => {
  const missing = () => Response.json({ code: "not_found" }, { status: 404 })

  test("gets `shut`, and the connection and the other blocks go on", async () => {
    const name = wiki()
    onLoad(api, (block, real) => {
      if (block === "conversation:broken")
        return new Response("", { status: 500 })
      return block === "conversation:missing" ? missing() : real
    })
    const bruno = await RawTab.enter(name, BRUNO, `conversation=${CHAT}`)
    const query = `${DOC_QUERY}&conversation=broken&conversation=${CHAT}&conversation=missing`
    const ana = await RawTab.enter(name, ANA, query)
    await until(() => ana.of("shut").length === 2, "both shut")
    await until(() => ana.opened.length && ana.binary.length === 2, "others")
    expect(ana.shut("conversation:broken")).toEqual(
      shutFrame("conversation:broken", "unavailable"),
    )
    expect(ana.shut("conversation:missing")).toEqual(
      shutFrame("conversation:missing", "not_found"),
    )
    ana.post("broken", "for nobody")
    const id = ana.post(CHAT, "hi")
    await until(() => ana.of("posted").some((f) => f.id === id), "posted")
    await until(() => bruno.of("message").length, "heard")
    expect(await membersIn(name)).toMatchObject({ [DOC]: 1, [CHAT_BLOCK]: 2 })
    expect([ana.closed, bruno.closed]).toEqual([null, null])
    expect(ana.of("posted")).toHaveLength(1)
  })

  test("the doc too: the conversation goes on, and the doc opens later on the same connection", async () => {
    const name = wiki()
    let broken = true
    onLoad(api, (block, real) =>
      broken && block === DOC ? new Response("", { status: 503 }) : real,
    )
    const ana = await RawTab.enter(
      name,
      ANA,
      `${DOC_QUERY}&conversation=${CHAT}`,
    )
    await until(() => ana.shut(DOC), "shut")
    expect(ana.shut(DOC)).toEqual(shutFrame(DOC, "unavailable"))
    ana.post(CHAT, "hi", "a")
    await until(() => ana.of("posted").length, "posted")
    broken = false
    await wait(1_050)
    ana.ws.send(opening(2))
    await until(() => ana.binary.length === 2, "doc")
    expect(ana.binary.map((m) => [m.t, m.n])).toEqual([
      ["all", 2],
      ["ask", 0],
    ])
    expect(ana.closed).toBeNull()
  })
})

describe("sixteen conversations open per connection", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => `c${i}`)
  const queryOf = (conversations: string[]) =>
    conversations.map((f) => `conversation=${f}`).join("&")

  test("the ones past that in the URL hear `limited`, and the others open", async () => {
    const ana = await RawTab.enter(wiki(), ANA, queryOf(many(18)))
    await until(() => ana.opened.length === 16, "sixteen")
    await until(() => ana.of("shut").length === 2, "the rest")
    expect(ana.of("shut")).toEqual([
      shutFrame("conversation:c16", "limited"),
      shutFrame("conversation:c17", "limited"),
    ])
    expect(new Set(ana.opened)).toEqual(new Set(many(16)))
    expect(ana.closed).toBeNull()
  })

  test("asking again for one of them does not take another place, not even while it is on its way", async () => {
    const name = wiki()
    const { promise, resolve } = Promise.withResolvers<void>()
    onLoad(api, async (_, real) => {
      await promise
      return real
    })
    const ana = await RawTab.enter(name, ANA, queryOf(many(16)))
    for (const conversation of many(16)) ana.open(conversation)
    ana.open("other")
    await until(() => ana.of("shut").length, "one too many")
    resolve()
    await until(() => ana.opened.length === 16, "sixteen")
    ana.open("c15")
    ana.open("c0")
    await until(() => ana.opened.length === 18, "again")
    expect(ana.of("shut")).toEqual([shutFrame("conversation:other", "limited")])
    ana.close("conversation:c3")
    ana.open("other")
    await until(() => ana.opened.at(-1) === "other", "one out, one in")
    expect(ana.of("shut")).toHaveLength(1)
  })
})

describe("deleting a single block", () => {
  const erase = async (name: string, block: Block) =>
    (await internal(name, "erase", { block })).json()

  test("the conversation: whoever has it open is told, and the doc and the other conversation go on", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, ANA)
    const bruno = await RawTab.enter(
      name,
      BRUNO,
      `conversation=${CHAT}&conversation=${PLAN}`,
    )
    await until(() => bruno.opened.length === 2, "conversations")
    bruno.post(CHAT, "secret")
    bruno.post(PLAN, "stays")
    await until(() => bruno.of("posted").length === 2, "posted")
    expect(await erase(name, CHAT_BLOCK)).toEqual({ closed: 1 })
    api.fill(name, CHAT_BLOCK, [])
    await until(() => bruno.of("shut").length, "shut")
    expect(bruno.of("shut")).toEqual([shutFrame(CHAT_BLOCK, "not_found")])
    ana.type("goes on")
    await ana.saved()
    bruno.post(PLAN, "here too")
    await until(() => bruno.of("posted").length === 3, "the other conversation")
    expect(await membersIn(name)).toEqual({ [DOC]: 1, [PLAN_BLOCK]: 1 })
    bruno.open(CHAT)
    await until(() => bruno.opened.length === 3, "open again")
    expect(bruno.of("conversation").at(-1)).toMatchObject({
      conversation: CHAT,
      messages: [],
    })
    expect([ana.closed, bruno.closed]).toEqual([null, null])
  })

  test("in the answer to a delivery, without a word about the room, it is the same", async () => {
    const name = wiki()
    const ana = await RawTab.enter(
      name,
      ANA,
      `conversation=${CHAT}&conversation=${PLAN}`,
    )
    await until(() => ana.opened.length === 2, "conversations")
    const real = api.handle.bind(api)
    api.handle = async (request) => {
      const body = await request.clone().text()
      const isChat = body.includes(name) && body.includes(CHAT_BLOCK)
      return isChat
        ? Response.json({ outcome: "gone", at: Date.now() })
        : real(request)
    }
    ana.post(PLAN, "stays")
    ana.post(CHAT, "already deleted")
    await until(() => ana.of("shut").length, "shut")
    expect(ana.of("shut")).toEqual([shutFrame(CHAT_BLOCK, "not_found")])
    await until(() => api.log(name, PLAN_BLOCK).length, "the other one")
    expect(await membersIn(name)).toEqual({ [PLAN_BLOCK]: 1 })
    api.handle = real
    ana.open(CHAT)
    await until(() => ana.opened.length === 3, "open again")
    expect(ana.of("conversation").at(-1)).toMatchObject({
      conversation: CHAT,
      messages: [],
    })
    expect(ana.closed).toBeNull()
  })

  test("with it still loading, whoever waits hears at once, and the content does not get in", async () => {
    const name = wiki()
    api.fill(name, CHAT_BLOCK, saved(3))
    const { promise, resolve } = Promise.withResolvers<void>()
    let loads = 0
    onLoad(api, async (_, real) => {
      if (!loads++) await promise
      return real
    })
    const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
    await until(() => loads, "loading")
    expect(await erase(name, CHAT_BLOCK)).toEqual({ closed: 1 })
    await until(() => ana.of("shut").length, "shut")
    api.fill(name, CHAT_BLOCK, saved(1))
    ana.open(CHAT)
    await until(() => ana.opened.length, "open again")
    resolve()
    await wait(50)
    expect(ana.of("shut")).toEqual([shutFrame(CHAT_BLOCK, "not_found")])
    expect(ana.of("conversation")).toMatchObject([{ messages: [{ id: "m0" }] }])
    const lines = "SELECT count(*) AS n FROM log"
    expect(await inside(name, (sql) => sql.exec(lines).one())).toEqual({ n: 1 })
  })

  test("the doc: whoever has it open is told, and the conversation goes on", async () => {
    const name = wiki()
    const ana = await RawTab.enter(
      name,
      ANA,
      `${DOC_QUERY}&conversation=${CHAT}`,
    )
    await until(() => ana.opened.length && ana.binary.length, "both")
    expect(await erase(name, DOC)).toEqual({ closed: 1 })
    await until(() => ana.of("shut").length, "shut")
    expect(ana.of("shut")).toEqual([shutFrame(DOC, "not_found")])
    ana.post(CHAT, "here")
    await until(() => ana.of("posted").length, "posted")
    expect(await membersIn(name)).toEqual({ [CHAT_BLOCK]: 1 })
    expect(ana.closed).toBeNull()
  })

  /** The API deletes its doc, tells the room to delete its own, and someone opens it. */
  async function afterErasing(name: string) {
    api.fill(name, DOC, [])
    api.snapshots.delete(name)
    await erase(name, DOC)
    api.fill(name, DOC, [])
    const bia = await DocPeer.join(name, "user:bia")
    const { gen = 0 } = bia.page ?? {}
    return { json: { gen }, text: bia.text }
  }

  test("the doc opened again is another one, and whoever had the old one notices", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, ANA)
    ana.type("secret")
    await ana.saved()
    const { gen } = ana.page ?? {}
    const { json } = await afterErasing(name)
    expect(json.gen).toBeGreaterThan(0)
    expect(json.gen).not.toBe(gen)
  })

  test("nothing that had already gone into the room's snapshot comes back", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, ANA)
    await limits(name, { compactMs: 0 })
    ana.type("secret")
    await ana.saved()
    await until(async () => (await snapshotIn(name)).upto > 2, "snapshot")
    expect((await afterErasing(name)).text).toBe("")
    expect(await roomText(name)).toBe("")
  })

  test("that nobody opened, or with a name that is not a block's, changes nothing", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
    await until(() => ana.opened.length, "open")
    expect(await erase(name, PLAN_BLOCK)).toEqual({ closed: 0 })
    const odd = await internal(name, "erase", { block: "nothing" })
    expect([odd.status, await odd.json()]).toEqual([
      400,
      { code: "bad_request" },
    ])
    expect(await membersIn(name)).toEqual({ [CHAT_BLOCK]: 1 })
    expect(ana.of("shut")).toEqual([])
  })
})

test("loads go three at a time, with the doc ahead of whoever waits", async () => {
  const name = wiki()
  const inFlight = new Set<string>()
  const order: string[] = []
  onLoad(api, async (block, real) => {
    order.push(block)
    inFlight.add(block)
    while (inFlight.has(block)) await wait(2)
    return real
  })
  const answered = async (block: Block, left: Block[]) => {
    inFlight.delete(block)
    await until(() => inFlight.size === left.length, "the next one")
    await wait(30)
    expect([...inFlight]).toEqual(left)
  }
  const ana = await RawTab.enter(name, ANA)
  for (const conversation of ["a", "b", "c", "d", "e"]) ana.open(conversation)
  await until(() => inFlight.size === 3, "three")
  ana.ws.send(opening())
  await ana.settled()
  expect([...inFlight]).toEqual([
    "conversation:a",
    "conversation:b",
    "conversation:c",
  ])
  await answered("conversation:b", ["conversation:a", "conversation:c", DOC])
  await answered("conversation:a", ["conversation:c", DOC, "conversation:d"])
  await answered(DOC, ["conversation:c", "conversation:d", "conversation:e"])
  inFlight.clear()
  await until(() => ana.opened.length === 5, "all open")
  expect(order).toEqual([
    ...[
      "conversation:a",
      "conversation:b",
      "conversation:c",
      DOC,
      "conversation:d",
      "conversation:e",
    ],
  ])
})

describe("who the error belongs to", () => {
  test("a damaged log in the room closes with 4503 whoever opens it, and not with 4400", async () => {
    const name = wiki()
    api.fill(name, CHAT_BLOCK, saved(1))
    const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
    await until(() => ana.opened.length, "open")
    await inside(name, (sql) => {
      sql.exec("UPDATE log SET data = CAST('{' AS BLOB)")
    })
    const bruno = await RawTab.enter(name, BRUNO, `conversation=${CHAT}`)
    expect(await bruno.out()).toEqual({
      code: Close.unavailable,
      reason: "room failed",
    })
    expect(ana.closed).toBeNull()
  })

  test("a message the disk does not write closes with 4503, and nobody sees it", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
    const bruno = await RawTab.enter(name, BRUNO, `conversation=${CHAT}`)
    await until(() => ana.opened.length && bruno.opened.length, "open")
    await tweakConversation(name, {
      append() {
        throw new Error("disk is full")
      },
    })
    ana.post(CHAT, "hi")
    expect(await ana.out()).toEqual({
      code: Close.unavailable,
      reason: "room failed",
    })
    expect([bruno.closed, bruno.of("message")]).toEqual([null, []])
  })

  const post = { t: "post", conversation: CHAT }
  test.each<[string, object | Uint8Array]>([
    ["opening what is not a block", { t: "open", block: "nothing" }],
    ["opening without saying what", { t: "open" }],
    ["opening the doc without the vector", { t: "open", block: DOC }],
    [
      "opening a conversation without a name",
      { t: "open", block: "conversation:" },
    ],
    ["closing what is not a block", { t: "close", block: 7 }],
    ["an empty event", { t: "event" }],
    ["an event for nobody", { t: "event", event: 1, to: [] }],
    ["a field without a name", { t: "field", seed: "paragraph" }],
    ["a seed that is not a name", { t: "field", field: "a", seed: "<p>" }],
    ["a message without a conversation", { t: "post", id: "a", parts: [] }],
    [
      "a message without an id",
      { ...post, parts: [{ type: "text", text: "x" }] },
    ],
    ["a message without parts", { ...post, id: "a" }],
    ["stopping without saying what", { t: "stop", conversation: CHAT }],
    ["a cut request for the doc", packDoc("open", 1, new Uint8Array([0]))],
    [
      "a vector that is not one",
      packDoc("open", 1, new Uint8Array(20).fill(255)),
    ],
    ["a cut edit", packDoc("edit", 1, new Uint8Array([1, 1]))],
  ])("%s closes with 4400, and only for the sender", async (_, frame) => {
    const name = wiki()
    const query = `${DOC_QUERY}&conversation=${CHAT}`
    const ana = await RawTab.enter(name, ANA, query)
    const bruno = await RawTab.enter(name, BRUNO, query)
    for (const tab of [ana, bruno])
      await until(() => tab.opened.length && tab.binary.length === 2, "open")
    ana.ws.send(frame instanceof Uint8Array ? frame : JSON.stringify(frame))
    expect(await ana.out()).toEqual(BAD_MESSAGE)
    expect(bruno.closed).toBeNull()
  })

  test.each([
    "conversation=a/b",
    "conversation=",
    "doc=%25%25",
    "doc=",
    `conversation=${CHAT}&doc=AA`,
  ])("the URL ?%s closes with 4400", async (query) => {
    const ana = await RawTab.enter(wiki(), ANA, query)
    expect(await ana.out()).toEqual(BAD_MESSAGE)
  })

  test("what this version does not know is ignored, and so is what belongs to a closed block", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
    await until(() => ana.opened.length, "open")
    const unknown = new Uint8Array([99, 0, 0, 0, 1, 7])
    expect(readDoc(unknown)).toBeNull()
    ana.send({ t: "news" })
    ana.ws.send(unknown)
    ana.ws.send(packDoc("edit", 1, new Uint8Array([1, 1])))
    ana.send({ t: "field", field: "body", seed: "paragraph" })
    ana.send({ t: "stop", conversation: CHAT, id: "none" })
    ana.post(PLAN, "for nobody")
    ana.close(PLAN_BLOCK)
    await ana.settled()
    ana.post(CHAT, "hi", "a")
    await until(() => ana.of("posted").length, "posted")
    expect([ana.closed, ana.of("refused")]).toEqual([null, []])
    expect(Object.keys((await infoOf(name)).blocks)).toEqual([CHAT_BLOCK])
  })
})

test("an agent's message goes into the conversation of an empty room, without opening anything else", async () => {
  const name = wiki()
  api.fill(name, CHAT_BLOCK, saved(2))
  expect(await (await sayAs(name, "hi")).json()).toEqual({ seq: 3 })
  expect(askedBy(name)).toEqual([CHAT_BLOCK])
  const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
  await until(() => ana.opened.length, "open")
  const [frame] = ana.of("conversation") as unknown as {
    messages: { parts: { type: "text"; text: string }[] }[]
  }[]
  expect(textOf(frame?.messages.at(-1)?.parts)).toBe("hi")
})
