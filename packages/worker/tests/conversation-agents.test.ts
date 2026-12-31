import { evictDurableObject } from "cloudflare:test"
import type { BlockState } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import {
  AGENT,
  Agents,
  ConversationTab,
  stateOf,
  text,
} from "./conversation-peer.ts"
import {
  CHAT,
  type FakeApi,
  internal,
  kick,
  mockApi,
  sayAs,
  stubOf,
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

/** The API says that this conversation always calls these agents. */
const always = (some: string[]) => {
  const state: BlockState = {
    ...{ last: 0, snapshot: null, entries: [], clients: [], agents: some },
  }
  api.on.set("state", () => Response.json(state))
}

const setAgents = async (
  name: string,
  some: unknown,
  conversation: string = CHAT,
) => {
  const res = await internal(name, "agents", { conversation, agents: some })
  return [res.status, await res.json()]
}

const nobodyElse = async (turns: number) => {
  await wait(50)
  expect(agents.speeches).toHaveLength(turns)
}

describe("the agent that every message calls", () => {
  test("comes from the API with the conversation, and applies to whoever did not say `to`", async () => {
    always([AGENT])
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.post("hi", "m1")
    const speech = await agents.turn()
    expect(speech.request).toMatchObject({ agent: AGENT, replyTo: "m1" })
    expect(speech.request.messages).toMatchObject([{ id: "m1", to: [AGENT] }])
    await ana.posted("m1")
    expect(ana.messages.get("m1")).toMatchObject({ to: [AGENT] })
    speech.say("hi!")
    speech.finish()
    await ana.answered()
    await nobodyElse(1)
  })

  test("adds to those the message already calls, without repeating", async () => {
    always([AGENT])
    const ana = await ConversationTab.open(wiki(), ANA)
    ana.ask("?", "m1", [REVIEWER, AGENT])
    await agents.turn(1)
    await ana.posted("m1")
    expect(ana.messages.get("m1")?.to).toEqual([AGENT, REVIEWER])
    await nobodyElse(2)
  })

  test("does not apply to what an agent or the app says: it would be a loop", async () => {
    always([AGENT])
    const name = wiki()
    await sayAs(name, "an event", { actor: REVIEWER })
    await sayAs(name, "other", { actor: "system:tasks", by: undefined })
    await nobodyElse(0)
    await sayAs(name, "hi", { actor: ANA, by: undefined })
    expect((await agents.turn()).request.by).toBe(ANA)
  })

  test("still applies after the room sleeps", async () => {
    always([AGENT])
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    await evictDurableObject(stubOf(name))
    ana.post("hi", "m1")
    expect((await agents.turn()).request.replyTo).toBe("m1")
  })

  test("changes with the conversation open, and only in it", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, ANA, {}, "plan")
    expect(await setAgents(name, [AGENT, AGENT])).toEqual([
      200,
      { agents: [AGENT] },
    ])
    await evictDurableObject(stubOf(name))
    plan.post("hi", "p1")
    ana.post("hi", "m1")
    expect((await agents.turn()).request.conversation).toBe(CHAT)
    await nobodyElse(1)
    await setAgents(name, [])
    ana.post("and now?", "m2")
    await ana.posted("m2")
    expect((await stateOf(name)).waiting).toBeUndefined()
    expect(ana.messages.get("m2")).not.toHaveProperty("to")
  })

  test.each<[string, unknown, string]>([
    ["a person", [ANA], CHAT],
    ["four", ["a", "b", "c", "d"].map((id) => `agent:${id}`), CHAT],
    ["nothing", undefined, CHAT],
    ["a conversation without a name", [AGENT], ""],
  ])("%s is not a valid list", async (_, some, conversation) => {
    expect(await setAgents(wiki(), some, conversation)).toEqual([
      400,
      { code: "bad_request" },
    ])
  })
})

describe("a message from the app itself", () => {
  const TASKS = "system:tasks"

  test("calls an agent on behalf of a person, and shows up with the app's name", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const asked = { id: "t1", actor: TASKS, by: ANA, to: [AGENT] }
    expect((await sayAs(name, "Review the plan", asked)).status).toBe(200)
    const speech = await agents.turn()
    expect(speech.request).toMatchObject({ by: ANA, replyTo: "t1" })
    await until(() => ana.list.length, "shown")
    expect(ana.list).toMatchObject([
      { id: "t1", actor: TASKS, by: ANA, parts: text("Review the plan") },
    ])
    await until(() => api.log(name).length === 1, "delivered")
    expect(api.log(name)).toMatchObject([{ actor: TASKS, by: ANA }])
    await kick(name, ANA)
    const { messages } = await until(async () => {
      const state = await stateOf(name)
      return state.answering.length ? null : state
    }, "cut")
    expect(messages.at(-1)).toMatchObject({ reason: "revoked", by: ANA })
  })

  test("only announces, with nobody behind it", async () => {
    const name = wiki()
    const res = await sayAs(name, "Bruno entered", {
      ...{ actor: TASKS, by: undefined },
    })
    expect(res.status).toBe(200)
    expect((await stateOf(name)).messages).toMatchObject([
      { actor: TASKS, by: null },
    ])
  })

  test.each([
    ["call an agent without anyone to answer for the message", { to: [AGENT] }],
    ["sign as the room", { actor: "system:realtime" }],
  ])("cannot %s", async (_, extra) => {
    const call = { actor: TASKS, by: undefined, ...extra }
    expect((await sayAs(wiki(), "?", call)).status).toBe(400)
  })
})
