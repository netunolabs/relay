import { evictDurableObject } from "cloudflare:test"
import { Close, type Here, MAX_EVENT_CHARS } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { ConversationTab, Tab } from "./conversation-peer.ts"
import {
  env,
  type FakeApi,
  info,
  inside,
  internal,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
  worker,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const [ANA, BRUNO, CARLA] = ["user:ana", "user:bruno", "user:carla"]
const TREE = { type: "tree-changed", ids: [["acme", 1]] }

const here = (tab: Tab) => tab.of("init")[0]?.people as Here[]
const idOf = (tab: Tab) => tab.of("init")[0]?.me as string
const events = (tab: Tab) => tab.of("event").map(({ event }) => event)
const tables = (name: string) =>
  inside(name, (sql) =>
    sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      )
      .toArray()
      .filter((t) => !/^(_cf|sqlite)/.test(t.name)),
  )

const utf8 = new TextDecoder()
/** Everything the room keeps, in any table. */
async function stored(name: string) {
  const all = await tables(name)
  expect(all.length).toBeGreaterThan(0)
  return inside(name, (sql) =>
    JSON.stringify(
      all.map((t) => sql.exec(`SELECT * FROM "${t.name}"`).toArray()),
      (_, value) => (value instanceof ArrayBuffer ? utf8.decode(value) : value),
    ),
  )
}

async function send(name: string, payload: object) {
  const res = await internal(name, "event", payload)
  return [res.status, await res.json()]
}
const OK = [200, { ok: true }]
const BAD = [400, { code: "bad_request" }]

/** What left the room before this has arrived: the last event goes to everyone. */
async function settled(name: string, ...tabs: Tab[]) {
  expect(await send(name, { event: "end" })).toEqual(OK)
  await until(() => tabs.every((t) => events(t).at(-1) === "end"), "settled")
  return tabs.map((tab) => events(tab).slice(0, -1))
}

/** The same, for what a tab sent: a request from the API could go ahead of it. */
async function heardFrom(sender: Tab, ...tabs: Tab[]) {
  sender.send({ t: "event", event: "end" })
  await until(() => tabs.every((t) => events(t).at(-1) === "end"), "heard")
  return [events(sender), ...tabs.map((tab) => events(tab).slice(0, -1))]
}

describe("presence in a room without any block", () => {
  test("shows who is there and on which screen, even after the room sleeps", async () => {
    const name = wiki()
    const ana = await Tab.open(name, ANA)
    ana.send({ t: "here", state: { screen: "kb" } })
    const bruno = await Tab.open(name, BRUNO, { level: "read" })
    const seen = () => JSON.stringify([here(bruno), bruno.of("people")])
    await until(() => seen().includes("kb"), "bruno sees ana")
    await evictDurableObject(stubOf(name))
    const carla = await Tab.open(name, CARLA)
    expect(here(carla).map((p) => [p.actor, p.state])).toEqual(
      expect.arrayContaining([
        [ANA, { screen: "kb" }],
        [BRUNO, null],
        [CARLA, null],
      ]),
    )
    const id = here(carla).find((p) => p.actor === BRUNO)?.id
    bruno.ws.close(1000)
    const gone = () => ana.of("people").flatMap((f) => f.gone as string[])
    await until(() => gone().includes(id ?? "?"), "ana sees bruno leave")
    expect(api.asked).toEqual([])
  })

  test("ignores what belongs to a block it did not open, and nobody leaves because of that", async () => {
    const name = wiki()
    const [ana, bruno] = [
      await Tab.open(name, ANA),
      await Tab.open(name, BRUNO),
    ]
    const parts = [{ type: "text", text: "hi" }]
    ana.send({ t: "post", conversation: "chat", id: "1", parts })
    ana.send({ t: "signal", keys: [["from before"]] })
    ana.ws.send(new Uint8Array([1, 2]))
    expect(await heardFrom(ana, bruno)).toEqual([[], []])
    expect([ana.closed, bruno.closed]).toEqual([null, null])
    expect(api.asked).toEqual([])
  })
})

describe("an event from the API", () => {
  test("reaches everyone, also those asleep, and says that it came from the API", async () => {
    const name = wiki()
    const [ana, bruno] = [
      await Tab.open(name, ANA),
      await Tab.open(name, BRUNO, { level: "read" }),
    ]
    await evictDurableObject(stubOf(name))
    expect(await send(name, { event: TREE })).toEqual(OK)
    expect(await send(name, { event: null })).toEqual(OK)
    expect(await settled(name, ana, bruno)).toEqual([
      [TREE, null],
      [TREE, null],
    ])
    expect(ana.of("event")[0]).toEqual({ t: "event", event: TREE, from: null })
    expect(await stored(name)).not.toContain(TREE.type)
  })

  test("with `to` only reaches the connections of those names, once in each", async () => {
    const name = wiki()
    const [ana1, ana2, bruno, writer] = [
      await Tab.open(name, ANA, { sid: "s1" }),
      await Tab.open(name, ANA, { sid: "s2" }),
      await Tab.open(name, BRUNO, { sid: "s3" }),
      await Tab.open(name, "agent:writer", { by: CARLA }),
    ]
    const tell = async (event: string, ...to: string[]) =>
      expect(await send(name, { event, to })).toEqual(OK)
    await tell("ana", ANA)
    await tell("session", "session:s2")
    await tell("agent", "agent:writer")
    await tell("both names", ANA, "session:s1")
    await tell("nobody", "user:nilo")
    await tell("everyone", "*", ANA)
    expect(await settled(name, ana1, ana2, bruno, writer)).toEqual([
      ["ana", "both names", "everyone"],
      ["ana", "session", "both names", "everyone"],
      ["everyone"],
      ["agent", "everyone"],
    ])
  })

  const widest = "x".repeat(MAX_EVENT_CHARS - 2)
  test.each<[string, object]>([
    ["without the event", {}],
    ["too large", { event: `${widest}x` }],
    ["for nobody", { event: TREE, to: [] }],
    ["for a name outside a list", { event: TREE, to: ANA }],
    ["for a name that does not exist", { event: TREE, to: ["ana"] }],
    ["for too many names", { event: TREE, to: Array(101).fill(ANA) }],
  ])("%s is refused, and does not arrive", async (_, payload) => {
    const name = wiki()
    const ana = await Tab.open(name, ANA)
    expect(await send(name, payload)).toEqual(BAD)
    expect(await send(name, { event: widest })).toEqual(OK)
    expect(await settled(name, ana)).toEqual([[widest]])
  })

  test("with nobody connected saves nothing, and does not wake the room later", async () => {
    const name = wiki()
    expect(await send(name, { event: TREE })).toEqual(OK)
    expect(await send(name, { event: TREE, to: [ANA] })).toEqual(OK)
    expect(await tables(name)).toEqual([])
    const alarm = inside(name, (_, state) => state.storage.getAlarm())
    expect(await alarm).toBeNull()
    expect(api.asked).toEqual([])
  })

  test("without a signature does not pass", async () => {
    const name = wiki()
    const ana = await Tab.open(name, ANA)
    const url = `${env.PUBLIC_URL}/internal/rooms/${name}/event`
    const body = JSON.stringify({ event: TREE })
    const res = await worker.fetch(url, { method: "POST", body })
    expect(res.status).toBe(401)
    expect(await settled(name, ana)).toEqual([[]])
  })
})

describe("an event from the screen", () => {
  test("reaches everyone but the sender, with the sender's connection, and nothing is saved", async () => {
    const name = wiki()
    const [ana, other, bruno] = [
      await Tab.open(name, ANA, { sid: "s1" }),
      await Tab.open(name, ANA, { sid: "s2" }),
      await Tab.open(name, BRUNO, { level: "read" }),
    ]
    ana.send({ t: "event", event: TREE })
    expect(await heardFrom(ana, other, bruno)).toEqual([[], [TREE], [TREE]])
    const from = idOf(ana)
    expect(bruno.of("event")[0]).toEqual({ t: "event", event: TREE, from })
    expect([api.asked, api.batches]).toEqual([[], []])
    expect(await stored(name)).not.toContain(TREE.type)
    const later = await ConversationTab.open(name, CARLA)
    expect(await settled(name, later)).toEqual([[]])
    ana.send({ t: "event", event: TREE })
    await until(() => events(later).length === 2, "later hears it")
    expect(events(later)).toEqual(["end", TREE])
    expect(await stored(name)).not.toContain(TREE.type)
    expect([later.of("message"), api.batches]).toEqual([[], []])
  })

  test("with `to` only reaches those names, once in each, and never the sender", async () => {
    const name = wiki()
    const [ana1, ana2, bruno, carla] = [
      await Tab.open(name, ANA, { sid: "s1" }),
      await Tab.open(name, ANA, { sid: "s2" }),
      await Tab.open(name, BRUNO, { sid: "s3", level: "read" }),
      await Tab.open(name, CARLA, { sid: "s4" }),
    ]
    const tell = (event: string, ...to: string[]) =>
      ana1.send({ t: "event", event, to })
    tell("bruno, twice", BRUNO, "session:s3")
    tell("myself", ANA)
    tell("everyone", "*", BRUNO)
    expect(await heardFrom(ana1, ana2, bruno, carla)).toEqual([
      [],
      ["myself", "everyone"],
      ["bruno, twice", "everyone"],
      ["everyone"],
    ])
  })

  test("from a read-only person closes their connection with `forbidden`, and does not arrive", async () => {
    const name = wiki()
    const ana = await Tab.open(name, ANA)
    const eve = await Tab.open(name, "user:eve", { level: "read" })
    eve.send({ t: "event", event: "forged" })
    const closed = { code: Close.forbidden, reason: "read only" }
    expect(await eve.out()).toEqual(closed)
    expect(await settled(name, ana)).toEqual([[]])
  })

  test.each<[string, object]>([
    ["without the event", {}],
    ["too large", { event: "x".repeat(MAX_EVENT_CHARS) }],
    ["for a name that does not exist", { event: TREE, to: ["bruno"] }],
  ])("%s closes with `bad_message`, and does not arrive", async (_, frame) => {
    const name = wiki()
    const bruno = await Tab.open(name, BRUNO)
    const eve = await Tab.open(name, "user:eve")
    eve.send({ t: "event", ...frame })
    expect((await eve.out()).code).toBe(Close.bad_message)
    expect(await settled(name, bruno)).toEqual([[]])
  })
})

describe("what the API asks for", () => {
  test("`info` says who is connected, and that there is no block", async () => {
    const name = wiki()
    const empty = { room: name, connections: 0, blocks: {} }
    expect(await info(name)).toMatchObject(empty)
    expect(await tables(name)).toEqual([])
    const ana = await Tab.open(name, ANA)
    expect(await info(name)).toMatchObject({ connections: 1, blocks: {} })
    ana.ws.close(1000)
    await until(async () => (await info(name)).connections === 0, "left")
  })
})

test("sharing too much closes with `too_big`, and the others stay", async () => {
  const name = wiki()
  const [ana, bruno] = [await Tab.open(name, ANA), await Tab.open(name, BRUNO)]
  ana.send({ t: "here", state: "x".repeat(5_000) })
  expect((await ana.out()).code).toBe(Close.too_big)
  await wait(50)
  expect(bruno.closed).toBeNull()
})
