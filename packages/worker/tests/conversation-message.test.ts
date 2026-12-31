import { MAX_POST_CHARS } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { Meter } from "../src/room/meter.ts"
import {
  AGENT,
  Agents,
  ConversationTab,
  rows,
  stateOf,
  text,
  textOf,
} from "./conversation-peer.ts"
import {
  abort,
  CHAT,
  expire,
  type FakeApi,
  info,
  kick,
  limit,
  mockApi,
  savedOf,
  sayAs,
  tweak,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})

const ANA = "user:ana"
const REVIEWER = "agent:reviewer"

/**
 * A message through the API: on Ana's behalf, by an agent of hers, if the test does not say
 * otherwise.
 */
async function call(name: string, said: string, extra: object = {}) {
  const res = await sayAs(name, said, extra)
  return [res.status, await res.json()]
}

describe("a message through the API, with the room empty", () => {
  test("is saved, reaches the database and calls the agent, which answers", async () => {
    const name = wiki()
    const by = { actor: REVIEWER, by: ANA }
    expect(
      await call(name, "look at this", { ...by, id: "m", to: [AGENT] }),
    ).toEqual([200, { seq: 1 }])
    const { request } = await agents.turn()
    expect(request).toMatchObject({
      room: name,
      conversation: CHAT,
      agent: AGENT,
      by: ANA,
    })
    expect(request.messages).toMatchObject([
      { id: "m", ...by, parts: text("look at this"), to: [AGENT] },
    ])
    const [speech] = agents.speeches
    speech?.say("seen")
    speech?.finish()
    await until(() => api.log(name).length === 2, "delivered")
    expect(api.log(name).map((e) => [e.seq, e.actor, e.by])).toEqual([
      [1, REVIEWER, ANA],
      [2, AGENT, ANA],
    ])
    expect(savedOf(api.log(name)[1])).toMatchObject({
      ...{ replyTo: "m", status: "done", parts: text("seen") },
    })
    expect((await info(name)).connections).toBe(0)
    await until(async () => (await expire(name)).expired, "cools again")
  })

  test("continues the conversation the API has, without repeating a number or an id", async () => {
    const name = wiki()
    expect(await call(name, "one", { id: "1" })).toEqual([200, { seq: 1 }])
    await until(async () => (await expire(name)).expired, "cold")
    expect(await call(name, "two", { id: "2" })).toEqual([200, { seq: 2 }])
    const again = { seq: 1, repeated: true }
    expect(await call(name, "one", { id: "1" })).toEqual([200, again])
    await until(() => api.log(name).length === 2, "delivered")
    expect(api.texts(name)).toEqual(["one", "two"])
  })

  test("on behalf of a person, reaches those in the conversation like any other", async () => {
    const name = wiki()
    const bruno = await ConversationTab.open(name, "user:bruno")
    const person = { actor: ANA, by: undefined, id: "m", to: [AGENT] }
    expect(await call(name, "hi", person)).toEqual([200, { seq: 1 }])
    const speech = await agents.turn()
    expect(speech.request.by).toBe(ANA)
    speech.say("hello")
    await bruno.heard("hello")
    expect(bruno.list).toMatchObject([
      { id: "m", seq: 1, actor: ANA, by: null, status: "done", to: [AGENT] },
    ])
    bruno.stop(speech.request.turn)
    expect(await bruno.answered()).toMatchObject([{ status: "stopped" }])
  })
})

describe("the same id again", () => {
  test("does not save or call again, also after the room crashes", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const same = { id: "m", to: [AGENT] }
    expect(await call(name, "hi", same)).toEqual([200, { seq: 1 }])
    await agents.turn()
    await until(() => ana.of("message").length, "shown")
    const again = [200, { seq: 1, repeated: true }]
    expect(await call(name, "hi", same)).toEqual(again)
    expect(await call(name, "another text", same)).toEqual(again)
    await abort(name)
    expect(await call(name, "hi", same)).toEqual(again)
    await wait(100)
    expect(agents.speeches).toHaveLength(1)
    expect((await stateOf(name)).messages.map((m) => textOf(m.parts))).toEqual([
      "hi",
      "",
    ])
    expect(ana.of("message")).toHaveLength(1)
  })

  test("from another author is a conflict, from the API or from the screen, and nothing gets in", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    await call(name, "from the agent", { id: "a" })
    ana.post("from Ana", "b")
    expect(await ana.posted("b")).toBe(2)
    const conflict = [409, { code: "conflict" }]
    expect(await call(name, "x", { id: "a", actor: REVIEWER })).toEqual(
      conflict,
    )
    expect(await call(name, "x", { id: "b" })).toEqual(conflict)
    ana.ask("x", "a")
    expect(await ana.refused("a")).toBe("conflict")
    expect([ana.closed, (await info(name)).seq]).toEqual([null, 2])
    expect(agents.speeches).toEqual([])
  })
})

test("an agent can call another, and that one yet another, always on behalf of the person", async () => {
  const name = wiki()
  const chain = [AGENT, REVIEWER, "agent:editor"]
  for (const [i, actor] of chain.entries()) {
    const next = chain[(i + 1) % chain.length] as string
    expect(
      await call(name, "over to you", { actor, to: [next] }),
    ).toMatchObject([200, { seq: 2 * i + 1 }])
    const speech = await agents.turn(i)
    expect(speech.request).toMatchObject({ agent: next, by: ANA })
    speech.say("done")
    speech.finish()
    await until(async () => (await info(name)).seq === 2 * i + 2, "answered")
  }
  await until(() => api.log(name).length === 6, "delivered")
  expect(new Set(api.log(name).map((e) => e.by))).toEqual(new Set([ANA]))
})

describe("the technical limits", () => {
  test("for an agent that is already answering: it gets in, and waits", async () => {
    const name = wiki()
    expect(await call(name, "?", { to: [AGENT] })).toEqual([200, { seq: 1 }])
    const carla = { id: "c", by: "user:carla", to: [AGENT] }
    expect(await call(name, "?", carla)).toEqual([200, { seq: 2 }])
    const { answering, waiting } = await stateOf(name)
    expect(answering).toHaveLength(1)
    expect(waiting).toEqual([{ id: "c", agent: AGENT, by: "user:carla" }])
  })

  test("full queue: `busy`, and the message does not get in", async () => {
    const name = wiki()
    const ask = (id: string) => call(name, "?", { id, to: [AGENT] })
    for (let i = 0; i <= 50; i++)
      expect(await ask(`m${i}`)).toEqual([200, { seq: i + 1 }])
    expect(await ask("x")).toEqual([429, { code: "busy" }])
    expect(await call(name, "only a note", { id: "x" })).toEqual([
      200,
      { seq: 52 },
    ])
    expect((await stateOf(name)).waiting).toHaveLength(50)
  })

  test("too much volume on behalf of the same person: `limited`, and the other goes on", async () => {
    const name = wiki()
    // 80 s of the pace fit at once: three of these, and not four.
    const meter = new Meter({ messages: 1_000, bytes: 2_000 })
    await tweak(name, { meter })
    const long = "x".repeat(MAX_POST_CHARS - 100)
    for (const seq of [1, 2, 3])
      expect(await call(name, long)).toEqual([200, { seq }])
    const limited = [429, { code: "limited" }]
    expect(await call(name, long)).toEqual(limited)
    expect(await call(name, long, { actor: ANA, by: undefined })).toEqual(
      limited,
    )
    const carla = { by: "user:carla" }
    expect(await call(name, long, carla)).toEqual([200, { seq: 4 }])
  })

  test("too big does not drain the person's balance: it is still `too_big`", async () => {
    const name = wiki()
    const meter = new Meter({ messages: 1_000, bytes: 10_000 })
    await stateOf(name)
    await tweak(name, { meter })
    const huge = "x".repeat(600_000)
    for (let i = 0; i < 4; i++)
      expect(await call(name, huge)).toEqual([413, { code: "too_big" }])
    expect(await call(name, "fits")).toEqual([200, { seq: 1 }])
  })

  test("without balance, repeating what already got in still returns its number", async () => {
    const name = wiki()
    await stateOf(name)
    await tweak(name, { meter: new Meter({ messages: 0.2, bytes: 10_000 }) })
    expect(await call(name, "hi", { id: "m" })).toEqual([200, { seq: 1 }])
    const limited = [429, { code: "limited" }]
    expect(await call(name, "hi", { id: "n" })).toEqual(limited)
    const again = [200, { seq: 1, repeated: true }]
    expect(await call(name, "hi", { id: "m" })).toEqual(again)
  })

  test("too big, or with the day full: says which, and nothing gets in", async () => {
    const name = wiki()
    const big = "x".repeat(MAX_POST_CHARS)
    expect(await call(name, big)).toEqual([413, { code: "too_big" }])
    await limit(name, { maxDayBytes: 10 })
    expect(await call(name, "hi")).toEqual([413, { code: "day" }])
    expect((await info(name)).seq).toBe(0)
  })
})

describe("the permission of the sender", () => {
  test("read before a kick is refused, even before the room is created", async () => {
    const name = wiki()
    const iat = Date.now()
    expect((await kick(name, ANA, iat)).status).toBe(200)
    const revoked = [403, { code: "revoked" }]
    expect(await call(name, "x", { iat: iat - 1_000, to: [AGENT] })).toEqual(
      revoked,
    )
    const own = { actor: ANA, by: undefined, iat }
    expect(await call(name, "x", own)).toEqual(revoked)
    expect((await info(name)).seq).toBe(0)
    expect(agents.speeches).toEqual([])
    expect(await call(name, "x", { iat: iat + 1 })).toEqual([200, { seq: 1 }])
  })

  test("the kick that arrives with the state still on its way counts too", async () => {
    const name = wiki()
    let [asked, free] = [false, false]
    api.on.set("state", async () => {
      asked = true
      while (!free) await wait(5)
      return Response.json({
        last: 0,
        snapshot: null,
        entries: [],
        clients: [],
      })
    })
    const said = call(name, "x", { to: [AGENT] })
    await until(() => asked, "asked")
    await kick(name, AGENT)
    free = true
    expect(await said).toEqual([403, { code: "revoked" }])
    expect(await rows(name, "log")).toEqual([])
  })

  test("when too old, needs to be read again", async () => {
    const name = wiki()
    const iat = Date.now() - 121_000
    expect(await call(name, "x", { iat })).toEqual([403, { code: "expired" }])
  })

  test("kicking whoever asked cuts the answer they started through the API", async () => {
    const name = wiki()
    await call(name, "?", { actor: REVIEWER, to: [AGENT] })
    const speech = await agents.turn()
    speech.say("so far")
    await until(async () => {
      const [turn] = (await stateOf(name)).answering
      return textOf(turn?.parts) === "so far"
    }, "started")
    await kick(name, REVIEWER)
    await until(() => speech.cancelled, "hung up")
    await until(() => api.log(name).length === 2, "delivered")
    expect(savedOf(api.log(name)[1])).toMatchObject({
      ...{ status: "interrupted", reason: "revoked", parts: text("so far") },
    })
  })
})
