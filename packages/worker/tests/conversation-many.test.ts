import { evictDurableObject } from "cloudflare:test"
import { conversationBlock } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  AGENT,
  Agents,
  ConversationTab,
  stateOf,
  text,
  textOf,
} from "./conversation-peer.ts"
import {
  CHAT,
  CHAT_BLOCK,
  type FakeApi,
  internal,
  mockApi,
  savedOf,
  sayAs,
  stubOf,
  until,
  wiki,
} from "./harness.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})

const ANA = "user:ana"
const BRUNO = "user:bruno"
const PLAN = "plan"
const PLAN_BLOCK = conversationBlock(PLAN)
const TRIO = [AGENT, "agent:reviewer", "agent:editor"]

/** Which conversations the frames this tab received belong to. */
const conversationsIn = (tab: ConversationTab) => [
  ...new Set(
    tab.frames.flatMap((f) => (f.conversation ? [f.conversation] : [])),
  ),
]

describe("two conversations in the same room", () => {
  test("have each their own history and their own count, even with equal ids", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, BRUNO, {}, PLAN)
    for (const id of ["1", "2", "3"]) chat.post(`chat ${id}`, id)
    for (const id of ["1", "2"]) plan.post(`plan ${id}`, id)
    expect(await chat.posted("3")).toBe(3)
    expect(await plan.posted("2")).toBe(2)
    await until(() => api.log(name, CHAT_BLOCK).length === 3, "chat")
    await until(() => api.log(name, PLAN_BLOCK).length === 2, "plan")
    expect(api.texts(name, CHAT_BLOCK)).toEqual(["chat 1", "chat 2", "chat 3"])
    expect(api.texts(name, PLAN_BLOCK)).toEqual(["plan 1", "plan 2"])
    expect(api.log(name, PLAN_BLOCK).map((e) => e.seq)).toEqual([1, 2])

    await evictDurableObject(stubOf(name))
    const late = await ConversationTab.open(name, "user:carla", {}, PLAN)
    expect(late.texts).toEqual(["plan 1", "plan 2"])
    plan.post("again", "1")
    plan.post("plan 3", "3")
    expect(await plan.posted("3")).toBe(3)
    expect((await stateOf(name)).seq).toBe(3)
    expect((await stateOf(name, PLAN)).messages.map((m) => m.seq)).toEqual([
      1, 2, 3,
    ])
  })

  test("with an agent writing in each, stopping one does not stop the other", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, ANA, {}, PLAN)
    chat.ask("chat?", "q")
    const inChat = await agents.turn(0)
    plan.ask("plan?", "q")
    const inPlan = await agents.turn(1)
    expect([inChat, inPlan].map((s) => s.request.conversation)).toEqual([
      CHAT,
      PLAN,
    ])
    const asked = (s: typeof inChat) =>
      s.request.messages.map((m) => textOf(m.parts))
    expect([asked(inChat), asked(inPlan)]).toEqual([["chat?"], ["plan?"]])
    inChat.say("in the chat")
    inPlan.say("in the plan")
    await Promise.all([chat.heard("in the chat"), plan.heard("in the plan")])

    // The id is of an answer in the other conversation: here it belongs to nobody.
    plan.stop(inChat.request.turn)
    chat.stop(inChat.request.turn)
    expect(await chat.answered()).toMatchObject([
      { status: "stopped", seq: 2, parts: text("in the chat"), stoppedBy: ANA },
    ])
    await until(() => inChat.cancelled, "hung up")
    inPlan.say(", to the end")
    inPlan.finish()
    expect(await plan.answered()).toMatchObject([
      { status: "done", seq: 2, parts: text("in the plan, to the end") },
    ])
    expect(inPlan.signal.aborted).toBe(false)
    await until(() => api.log(name, PLAN_BLOCK).length === 2, "delivered")
    expect(api.log(name, PLAN_BLOCK).map((e) => savedOf(e).status)).toEqual([
      "done",
      "done",
    ])
  })

  test("only reach those who opened them: the other does not show up even in passing", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, BRUNO, {}, PLAN)
    const both = await ConversationTab.open(name, "user:carla")
    both.send({ t: "open", block: PLAN_BLOCK })
    await until(() => both.of("conversation").length === 2, "both open")
    chat.ask("a secret of the chat", "q", TRIO.slice(0, 2))
    const [first, second] = [await agents.turn(0), await agents.turn(1)]
    first.say("secret")
    second.say("secret")
    await chat.heard("secret")
    first.finish()
    second.finish([])
    await chat.answered()
    await until(() => chat.of("end").length, "the silent one")
    plan.post("hi", "p")
    await plan.posted("p")
    await until(() => both.of("message").length === 3, "carla sees all")

    expect(conversationsIn(chat)).toEqual([CHAT])
    expect(conversationsIn(plan)).toEqual([PLAN])
    expect(JSON.stringify(plan.frames)).not.toContain("secret")
    expect(conversationsIn(both).sort()).toEqual([CHAT, PLAN])
    expect(both.of("turn").every((f) => f.conversation === CHAT)).toBe(true)
  })

  test("whoever closes one stops receiving it, and goes on in the other", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const both = await ConversationTab.open(name, BRUNO)
    both.send({ t: "open", block: PLAN_BLOCK })
    await until(() => both.of("conversation").length === 2, "both open")
    both.send({ t: "close", block: CHAT_BLOCK })
    both.send({
      t: "post",
      conversation: CHAT,
      id: "x",
      parts: text("nobody gets this"),
    })
    both.send({
      t: "post",
      conversation: PLAN,
      id: "p",
      parts: text("in the plan"),
    })
    await both.posted("p")
    chat.post("after he left", "c")
    expect(await chat.posted("c")).toBe(1)
    both.send({
      t: "post",
      conversation: PLAN,
      id: "p2",
      parts: text("still here"),
    })
    await both.posted("p2")
    expect(both.of("message").map((f) => f.conversation)).toEqual([PLAN, PLAN])
    expect(both.closed).toBeNull()
  })
})

describe("the answer limits belong to the room, and not to each conversation", () => {
  test("three per person, adding up the conversations and what they asked for through the API", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, ANA, {}, PLAN)
    const bruno = await ConversationTab.open(name, BRUNO, {}, PLAN)
    chat.ask("?", "c1", TRIO.slice(0, 2))
    await chat.posted("c1")
    plan.ask("?", "p1", TRIO.slice(0, 2))
    expect(await plan.posted("p1")).toBe(1)
    await until(() => plan.queue.length, "waiting")
    expect(plan.queue).toEqual([`p1 ${AGENT}`])
    const byApi = await sayAs(name, "?", {
      conversation: "third",
      to: [AGENT],
    })
    expect([byApi.status, await byApi.json()]).toEqual([200, { seq: 1 }])
    bruno.ask("?", "b1", ["agent:editor"])
    expect(await bruno.posted("b1")).toBe(2)
    await until(() => agents.speeches.length === 4, "bruno's turn")

    // A slot in the first conversation goes to whoever has waited longest, in another one.
    ;(await agents.turn(0)).finish()
    expect((await agents.turn(4)).request).toMatchObject({
      ...{ conversation: PLAN, agent: AGENT, replyTo: "p1" },
    })
    await until(() => !plan.queue.length, "nobody waits here")
    ;(await agents.turn(1)).finish()
    expect((await agents.turn(5)).request.conversation).toBe("third")
  })

  test("whoever waits does not depend on the clock ticking between two agents of a message", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, ANA, {}, PLAN)
    chat.ask("?", "c1", TRIO.slice(0, 2))
    await chat.posted("c1")
    let now = Date.now()
    const clock = vi.spyOn(Date, "now").mockImplementation(() => ++now)
    plan.ask("?", "p1", TRIO.slice(0, 2))
    await until(() => plan.queue.length, "waiting")
    clock.mockRestore()
    expect(plan.queue).toEqual([`p1 ${AGENT}`])
  })

  test("ten in the whole room", async () => {
    const name = wiki()
    const conversations = [CHAT, PLAN, "third"]
    for (const [i, conversation] of conversations.entries()) {
      const tab = await ConversationTab.open(
        name,
        `user:p${i}`,
        {},
        conversation,
      )
      tab.ask("?", "q", TRIO)
      await tab.posted("q")
    }
    const last = await ConversationTab.open(name, BRUNO, {}, "fourth")
    last.ask("?", "x", TRIO.slice(0, 2))
    expect(await last.posted("x")).toBe(1)
    const res = await internal(name, "info")
    const { blocks } = (await res.json()) as {
      blocks: Record<string, { turns: number; waiting: number }>
    }
    const all = Object.values(blocks)
    expect(all.map((b) => b.turns)).toEqual([3, 3, 3, 1])
    expect(all.map((b) => b.waiting)).toEqual([0, 0, 0, 1])
  })
})
