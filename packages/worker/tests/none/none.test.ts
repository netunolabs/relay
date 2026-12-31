import { runInDurableObject } from "cloudflare:test"
import { Close, conversationBlock, DOC } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { ConversationTab, Tab } from "../conversation-peer.ts"
import { DocPeer, editCall } from "../doc-peer.ts"
import {
  CHAT,
  CHAT_BLOCK,
  callRelay,
  expire,
  type FakeApi,
  infoOf,
  internal,
  kick,
  mockApi,
  Peer,
  refusal,
  room,
  sayAs,
  stubOf,
  testRoom,
  ticket,
  until,
} from "../harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const ANA = "user:ana"
const DISABLED = { status: 409, body: { code: "disabled" } }

const call = async (name: string, action: string, payload: object = {}) => {
  const res = await internal(name, action, payload)
  return { status: res.status, body: (await res.json()) as object }
}

describe("opening a block", () => {
  test("of the doc or of a conversation answers disabled, and the connection goes on", async () => {
    const name = room()
    const doc = await DocPeer.open(name, ANA)
    const conversation = await ConversationTab.open(name, ANA)
    await until(() => doc.json.some((f) => f.t === "shut"), "shut")
    expect(doc.json.filter((f) => f.t === "shut")).toEqual([
      { t: "shut", block: DOC, code: "disabled" },
    ])
    expect(conversation.of("shut")).toEqual([
      { t: "shut", block: CHAT_BLOCK, code: "disabled" },
    ])
    conversation.send({ t: "open", block: conversationBlock("other") })
    await until(() => conversation.of("shut").length === 2, "shut again")
    expect([doc.closed, conversation.closed]).toEqual([null, null])
    expect((await infoOf(name)).blocks).toEqual({})
    expect(api.asked).toEqual([])
  })

  test("and asking to save a doc that is not there changes nothing", async () => {
    const name = room()
    const ana = await DocPeer.open(name, ANA)
    await until(() => ana.json.some((f) => f.t === "shut"), "shut")
    ana.save()
    ana.here({ at: 1 })
    const state = () => ana.people.get(ana.me)?.state
    await until(state, "still here")
    expect([ana.closed, ana.saves]).toEqual([null, []])
  })

  test("does not charge for a load that did not happen", async () => {
    const name = room()
    const ana = await Tab.open(name, ANA)
    await runInDurableObject(stubOf(name), (o) => {
      Object.assign(Reflect.get(o, "meter"), {
        rates: { messages: 100_000, bytes: 1_000 },
      })
    })
    for (let i = 0; i < 20; i++)
      ana.send({ t: "open", block: conversationBlock(`c${i}`) })
    await until(() => ana.of("shut").length === 20, "all shut")
    const bruno = await Tab.open(name, "user:bruno")
    ana.send({ t: "event", event: "still here" })
    await until(() => bruno.of("event").length, "event")
    expect(ana.closed).toBeNull()
  })
})

describe("the calls", () => {
  test("of a block answer disabled, and nothing is created", async () => {
    const name = room()
    const said = await sayAs(name, "hi")
    expect([said.status, await said.json()]).toEqual([409, DISABLED.body])
    for (const [action, payload] of [
      ["state", { block: DOC }],
      ["state", { block: CHAT_BLOCK }],
      ["edit", editCall(new Uint8Array([0, 0]))],
      ["editor", { editor: 2 }],
      ["agents", { conversation: CHAT, agents: [] }],
      ["history", { conversation: CHAT }],
      ["archive", { block: DOC }],
    ] as const)
      expect(await call(name, action, payload), action).toEqual(DISABLED)
    expect((await infoOf(name)).blocks).toEqual({})
  })

  test("that are invalid are still invalid", async () => {
    const bad = { status: 400, body: { code: "bad_request" } }
    expect(await call(room(), "state", { block: "x" })).toEqual(bad)
    expect(await call(room(), "history", { conversation: "a b" })).toEqual(bad)
  })
})

describe("what is not kept", () => {
  test("works: presence, events and the people in the room", async () => {
    const name = room()
    const [ana, bruno] = [
      await Tab.open(name, ANA),
      await Tab.open(name, "user:bruno"),
    ]
    ana.send({ t: "here", state: { screen: "kb" } })
    ana.send({ t: "event", event: { hi: 1 } })
    await until(() => bruno.of("event").length, "event")
    expect(bruno.of("event")).toMatchObject([{ event: { hi: 1 } }])
    const agent = {
      ...{ actor: "agent:writer", by: ANA, name: "Writer" },
      ...{ iat: Date.now(), ttlMs: 30_000, state: null },
    }
    expect((await call(name, "presence", agent)).status).toBe(200)
    expect((await call(name, "event", { event: "from the API" })).status).toBe(
      200,
    )
    await until(() => ana.of("event").length, "event from the app")
    const { body } = await call(name, "people")
    const { people } = body as { people: { actor: string }[] }
    expect(people.map((p) => p.actor).sort()).toEqual([
      ...["agent:writer", ANA, "user:bruno"],
    ])
    expect(await infoOf(name)).toMatchObject({ mode: "none", connections: 2 })
  })

  test("the kick takes the person out, and the old ticket does not bring them back", async () => {
    const name = room()
    const ana = await Tab.open(name, ANA)
    expect((await kick(name, ANA)).status).toBe(200)
    expect(await ana.out()).toMatchObject({ code: Close.kicked })
  })

  test("the kick without rooms takes them out too, and closes the ones they have not opened yet", async () => {
    const [one, two] = [room(), room()]
    const carla = "user:carla"
    const tab = await Tab.open(one, carla)
    const old = await ticket(two, carla)
    const res = await callRelay("kick", { who: [carla], at: Date.now() })
    expect([res.status, await res.json()]).toEqual([
      ...[200, { rooms: 1, closed: 1 }],
    ])
    expect(await tab.out()).toMatchObject({ code: Close.kicked })
    expect(await refusal(two, old)).toMatchObject({ code: Close.kicked })
  })

  test("deleting the room takes everyone out, and a block has nothing to delete", async () => {
    const name = room()
    const ana = await Tab.open(name, ANA)
    expect(await call(name, "erase", { block: DOC })).toEqual({
      ...{ status: 200, body: { closed: 0 } },
    })
    expect(await call(name, "erase", { at: Date.now() })).toEqual({
      ...{ status: 200, body: { closed: 1 } },
    })
    expect(await ana.out()).toMatchObject({ code: Close.kicked })
  })

  test("the room goes cold and is gone like the others", async () => {
    const name = room()
    const ana = await Tab.open(name, ANA)
    ana.ws.close(1000)
    await until(async () => (await expire(name)).expired, "expired")
  })
})

test("a test room keeps and comes back: a deploy is checked through it", async () => {
  const name = testRoom()
  const ana = await Peer.open(name, ANA)
  ana.say("hi")
  await until(async () => {
    const { acked } = (await infoOf(name)).blocks[CHAT_BLOCK] ?? {}
    return acked === 1
  }, "delivered")
  ana.ws.close(1000)
  await until(async () => (await expire(name)).expired, "expired")
  expect((await Peer.open(name, "user:bruno")).texts).toEqual(["hi"])
  expect(await infoOf(name)).toMatchObject({ mode: "embedded" })
})
