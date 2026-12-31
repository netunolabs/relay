import {
  abortAllDurableObjects,
  evictDurableObject,
  runDurableObjectAlarm,
} from "cloudflare:test"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  AGENT,
  Agents,
  ConversationTab,
  rows,
  savedOf,
  stateOf,
  text,
} from "./conversation-peer.ts"
import {
  abort,
  CHAT,
  CHAT_BLOCK,
  expire,
  type FakeApi,
  infoOf,
  inside,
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
const BRUNO = "user:bruno"
const CARLA = "user:carla"
const REVIEWER = "agent:reviewer"

/** The agent answers Ana (`q`), and these questions arrive meanwhile, in order. */
async function crowd(
  asked: [who: string, id: string][],
  claims: Record<string, { iat: number }> = {},
) {
  const name = wiki()
  const ana = await ConversationTab.open(name, ANA)
  ana.ask("?", "q")
  const first = await agents.turn()
  const tabs = new Map([[ANA, ana]])
  for (const [who, id] of asked) {
    const tab =
      tabs.get(who) ?? (await ConversationTab.open(name, who, claims[who]))
    tabs.set(who, tab)
    tab.ask(id, id)
    await tab.posted(id)
  }
  return { name, ana, tabs, first }
}

const waits = (name: string) =>
  stateOf(name).then(({ waiting = [] }) => waiting.map((w) => w.id))

describe("what arrives while the agent answers", () => {
  test("waits, and becomes a single answer, on behalf of whoever called first", async () => {
    const { name, ana, tabs, first } = await crowd([
      [CARLA, "c1"],
      [ANA, "a1"],
    ])
    ana.post("a note", "r")
    await ana.posted("r")
    expect(ana.waiting).toEqual([
      { id: "c1", agent: AGENT, by: CARLA },
      { id: "a1", agent: AGENT, by: ANA },
    ])
    expect(await rows(name, "turns")).toHaveLength(1)
    expect(agents.speeches).toHaveLength(1)

    first.say("one")
    first.finish()
    const { request, ...second } = await agents.turn(1)
    expect(request).toMatchObject({
      ...{ room: name, conversation: CHAT, agent: AGENT, by: CARLA },
      ...{ replyTo: "c1", answers: ["c1", "a1"] },
    })
    expect(request.turn).not.toBe(first.request.turn)
    // The API already has the questions: what it has not confirmed yet goes along.
    expect(request.messages.at(-1)?.id).toBe(first.request.turn)
    await until(() => !ana.waiting.length, "nobody waits")
    expect([...ana.answering.values()]).toMatchObject([
      { by: CARLA, replyTo: "c1", answers: ["c1", "a1"] },
    ])
    const speech = agents.speeches[1]
    speech?.say("two")
    speech?.finish()
    expect(second.cancelled).toBe(false)
    const answers = await tabs.get(CARLA)?.answered(2)
    expect(answers).toMatchObject([
      { replyTo: "q", parts: text("one") },
      { by: CARLA, replyTo: "c1", answers: ["c1", "a1"], parts: text("two") },
    ])
    expect(answers?.[0]).not.toHaveProperty("answers")
    expect(await rows(name, "calls")).toEqual([])
    await until(() => api.log(name).length === 6, "delivered")
    expect(savedOf(api.log(name).at(-1))).toMatchObject({
      ...{ replyTo: "c1", answers: ["c1", "a1"] },
    })
  })

  test("alone, it is an ordinary answer: with `replyTo` only", async () => {
    const { first } = await crowd([[CARLA, "c1"]])
    first.finish()
    const { request } = await agents.turn(1)
    expect(request).toMatchObject({ by: CARLA, replyTo: "c1" })
    expect(request).not.toHaveProperty("answers")
  })

  test("never shows up without an answer and without waiting", async () => {
    const { ana, first } = await crowd([[CARLA, "c1"]])
    first.say("one")
    first.finish()
    await agents.turn(1)
    await until(() => ana.of("waiting").length === 2, "left the queue")
    const seen = ana.frames.flatMap((f) => {
      const { id } = (f.message ?? f.turn ?? {}) as { id?: string }
      return ["message", "answering", "waiting"].includes(f.t)
        ? [`${f.t} ${id?.replace(/turn\..*/, "answer") ?? ""}`.trim()]
        : []
    })
    expect(seen).toEqual([
      ...["message q", "answering answer"],
      ...["waiting", "message c1"],
      ...["message answer", "answering answer", "waiting"],
    ])
  })

  test("reaches someone who arrives midway, and vanishes for those already there", async () => {
    const { name, first } = await crowd([[CARLA, "c1"]])
    const bruno = await ConversationTab.open(name, BRUNO)
    expect(bruno.queue).toEqual([`c1 ${AGENT}`])
    first.finish()
    await until(() => !bruno.queue.length, "nobody waits")
    expect(
      (await ConversationTab.open(name, BRUNO)).of("conversation")[0],
    ).not.toHaveProperty("waiting")
  })

  test("the same message repeated waits only once", async () => {
    const { name, tabs } = await crowd([[CARLA, "c1"]])
    tabs.get(CARLA)?.ask("c1", "c1")
    await until(() => tabs.get(CARLA)?.of("posted").length === 2, "repeated")
    expect(await waits(name)).toEqual(["c1"])
  })

  test("two agents, or the same one in two conversations, do not wait for each other", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, ANA, {}, "plan")
    ana.ask("?", "q", [AGENT, REVIEWER])
    plan.ask("?", "q")
    await agents.turn(2)
    expect(await waits(name)).toEqual([])
    ana.ask("and now?", "q2", [AGENT, REVIEWER])
    await ana.posted("q2")
    expect(ana.queue).toEqual([`q2 ${REVIEWER}`, `q2 ${AGENT}`])
    const mine = agents.speeches.find(({ request: r }) => r.agent === REVIEWER)
    mine?.finish()
    const { request } = await agents.turn(3)
    expect(request).toMatchObject({ agent: REVIEWER, replyTo: "q2" })
    await until(() => ana.queue.length === 1, "one left")
    expect(ana.queue).toEqual([`q2 ${AGENT}`])
    expect(plan.queue).toEqual([])
  })

  test("goes in the request even with a long conversation after it, if the API does not have it yet", async () => {
    const { ana, first } = await crowd([])
    api.sync = "down"
    ana.ask("the one that waits", "a1")
    for (let i = 0; i < 60; i++) ana.post("hi", `m${i}`)
    await ana.posted("m59")
    first.finish()
    const { messages } = (await agents.turn(1)).request
    expect(messages[0]?.id).toBe("a1")
    expect(messages).toHaveLength(61)
  })

  test("goes in the request even if the API only has the first of those that ask", async () => {
    const { name, ana, first } = await crowd([[ANA, "a1"]])
    const pending = async () =>
      (await infoOf(name)).blocks[CHAT_BLOCK]?.pending ?? 0
    await until(async () => !(await pending()), "delivered")
    api.sync = "down"
    ana.ask("the one the API lacks", "a2")
    for (let i = 0; i < 60; i++) ana.post("hi", `m${i}`)
    await ana.posted("m59")
    first.finish()
    const { messages, answers } = (await agents.turn(1)).request
    expect(answers).toEqual(["a1", "a2"])
    expect(messages[0]?.id).toBe("a2")
  })

  test("goes in the request also when the API already has everything: it never comes empty", async () => {
    const { name, first } = await crowd([[CARLA, "c1"]])
    await until(
      async () => (await infoOf(name)).blocks[CHAT_BLOCK]?.pending === 0,
      "delivered",
    )
    // Silent, it leaves no message: nothing is left to confirm.
    first.finish()
    const { messages } = (await agents.turn(1)).request
    expect(messages.map((m) => m.id)).toEqual(["c1"])
  })
})

test("the slot goes to whoever has waited longest, in any conversation of the room", async () => {
  const name = wiki()
  const ana = await ConversationTab.open(name, ANA)
  const plan = await ConversationTab.open(name, ANA, {}, "plan")
  ana.ask("?", "q", [AGENT, REVIEWER, "agent:editor"])
  await agents.turn(2)
  plan.ask("?", "old")
  await plan.posted("old")
  await wait(5)
  ana.ask("?", "new", ["agent:free"])
  await ana.posted("new")
  agents.speeches[0]?.finish()
  expect((await agents.turn(3)).request).toMatchObject({
    ...{ conversation: "plan", replyTo: "old" },
  })
  await wait(50)
  expect(ana.queue).toEqual(["new agent:free"])
})

test("whoever is at the limit waits, and does not hold what another asks the same agent", async () => {
  const FREE = "agent:free"
  const name = wiki()
  const ana = await ConversationTab.open(name, ANA)
  const bruno = await ConversationTab.open(name, BRUNO)
  ana.ask("?", "q", [AGENT, REVIEWER, "agent:editor"])
  await agents.turn(2)
  ana.ask("?", "a1", [FREE])
  await ana.posted("a1")
  bruno.ask("?", "b1", [FREE])
  const theirs = await agents.turn(3)
  expect(theirs.request).toMatchObject({ agent: FREE, by: BRUNO })
  expect(theirs.request).toMatchObject({ replyTo: "b1" })
  expect(theirs.request).not.toHaveProperty("answers")
  await until(() => ana.queue.length === 1, "one left")
  expect(ana.queue).toEqual([`a1 ${FREE}`])
  theirs.finish()
  agents.speeches[0]?.finish()
  expect((await agents.turn(4)).request).toMatchObject({
    ...{ agent: FREE, by: ANA, replyTo: "a1" },
  })
})

describe("stopping", () => {
  test("the answer in progress does not stop the queue: the next one starts", async () => {
    const { ana, first } = await crowd([[CARLA, "c1"]])
    first.say("so far")
    await ana.heard("so far")
    ana.stop(first.request.turn)
    const { request } = await agents.turn(1)
    expect(request).toMatchObject({ by: CARLA, replyTo: "c1" })
    expect(request.messages.at(-1)).toMatchObject({
      ...{ id: first.request.turn, status: "stopped", stoppedBy: ANA },
    })
    await until(() => first.cancelled, "hung up")
  })

  test("a waiting message takes it out of the queue, and it stays in the conversation", async () => {
    const { name, ana, first } = await crowd([
      [CARLA, "c1"],
      [CARLA, "c2"],
    ])
    ana.stop("c1")
    await until(() => ana.queue.length === 1, "one left")
    first.finish()
    const { request } = await agents.turn(1)
    expect(request).toMatchObject({ replyTo: "c2" })
    expect(request).not.toHaveProperty("answers")
    expect((await stateOf(name)).messages.map((m) => m.id)).toContain("c1")
  })

  test("one that called two agents only takes it out of the queue of the one that has not picked it up", async () => {
    const { name, ana, first } = await crowd([])
    ana.ask("?", "a1", [AGENT, REVIEWER])
    await agents.turn(1)
    await until(() => ana.queue.length, "waiting")
    ana.stop("a1")
    await until(() => !ana.queue.length, "left the queue")
    expect([...ana.answering.values()].map((l) => l.agent)).toEqual([
      AGENT,
      REVIEWER,
    ])
    first.finish()
    await until(async () => (await rows(name, "turns")).length === 1, "ended")
    await wait(50)
    expect(agents.speeches).toHaveLength(2)
  })

  test("a read-only person takes nobody out of the queue", async () => {
    const { name } = await crowd([[CARLA, "c1"]])
    const bruno = await ConversationTab.open(name, BRUNO, { level: "read" })
    bruno.stop("c1")
    await bruno.out()
    expect(await waits(name)).toEqual(["c1"])
  })
})

describe("whoever loses access", () => {
  const revoke = async (name: string, who: string, at = Date.now()) =>
    expect((await kick(name, who, at)).status).toBe(200)

  test("leaves the queue only with what they asked up to then", async () => {
    const { name, ana, first } = await crowd([
      [CARLA, "c1"],
      [BRUNO, "b1"],
      [CARLA, "c2"],
    ])
    await revoke(name, CARLA)
    await until(() => ana.queue.length === 1, "carla left")
    expect(ana.queue).toEqual([`b1 ${AGENT}`])
    first.finish()
    expect((await agents.turn(1)).request).toMatchObject({
      ...{ by: BRUNO, replyTo: "b1" },
    })
  })

  test("with a time from before the ticket, nobody leaves", async () => {
    const { name } = await crowd([[CARLA, "c1"]])
    await revoke(name, CARLA, Date.now() - 60_000)
    expect(await waits(name)).toEqual(["c1"])
  })

  test("and is the one the answer acts for: it stops, and the others' questions go back to the queue and go on", async () => {
    const { name, ana, first } = await crowd([
      [CARLA, "c1"],
      [ANA, "a1"],
      [CARLA, "c2"],
      [BRUNO, "b1"],
    ])
    first.finish()
    const second = await agents.turn(1)
    second.say("for everyone")
    await ana.heard("for everyone")
    await revoke(name, CARLA)
    const { request } = await agents.turn(2)
    expect(request).toMatchObject({
      ...{ by: ANA, replyTo: "a1", answers: ["a1", "b1"] },
    })
    expect(await ana.answered(1)).toMatchObject([
      {
        ...{ id: second.request.turn, by: CARLA, reason: "revoked" },
        ...{ answers: ["c1", "a1", "c2", "b1"], parts: text("for everyone") },
      },
    ])
    expect(await rows(name, "calls")).toHaveLength(2)
  })

  test("and only had a question in the same answer: it goes on, for the one it acts for", async () => {
    const { name, ana, first } = await crowd([
      [ANA, "a1"],
      [CARLA, "c1"],
    ])
    first.finish()
    const second = await agents.turn(1)
    await revoke(name, CARLA)
    second.say("still here")
    second.finish()
    expect(await ana.answered()).toMatchObject([
      { by: ANA, status: "done", answers: ["a1", "c1"] },
    ])
  })

  test("is the agent: the answer stops, and its queue ends", async () => {
    const { name, ana } = await crowd([[CARLA, "c1"]])
    ana.ask("?", "r", [REVIEWER])
    await agents.turn(1)
    ana.ask("?", "r2", [REVIEWER])
    await ana.posted("r2")
    await revoke(name, AGENT)
    expect(await ana.answered()).toMatchObject([
      { actor: AGENT, replyTo: "q", reason: "revoked" },
    ])
    await until(() => ana.queue.length === 1, "only the other's")
    expect(ana.queue).toEqual([`r2 ${REVIEWER}`])
    await wait(50)
    expect(agents.speeches).toHaveLength(2)
  })

  test("is the agent, still valid: what is asked later does not fall with the next kick", async () => {
    const { name, ana } = await crowd([])
    await revoke(name, AGENT)
    await ana.answered()
    ana.ask("?", "a1")
    await agents.turn(1)
    ana.ask("?", "a2")
    await ana.posted("a2")
    await revoke(name, "session:of-another-person")
    await wait(50)
    expect(ana.queue).toEqual([`a2 ${AGENT}`])
    expect([...ana.answering.values()]).toMatchObject([{ replyTo: "a1" }])
  })

  test.each([
    ["in memory", async () => {}],
    ["and the room crashes meanwhile", abort],
  ])(
    "does not go back to the queue, not even after the door forgets: %s",
    async (_, fall) => {
      const { name, first } = await crowd([
        [ANA, "a1"],
        [CARLA, "c1"],
        [BRUNO, "b1"],
      ])
      first.finish()
      const second = await agents.turn(1)
      second.mark("0")
      await until(
        async () => (await rows(name, "turns"))[0]?.cursor === "0",
        "marked",
      )
      await revoke(name, CARLA)
      await inside(name, (sql) => sql.exec("DELETE FROM kicks"))
      await fall(name)
      await stateOf(name)
      await revoke(name, ANA)
      const last = await until(
        () => agents.speeches.find((s) => s.request.by === BRUNO),
        "bruno's turn",
      )
      expect(last.request).toMatchObject({ replyTo: "b1" })
      expect(last.request).not.toHaveProperty("answers")
      expect(await rows(name, "calls")).toHaveLength(1)
      expect(agents.speeches.map((s) => s.request.by)).not.toContain(CARLA)
    },
  )

  test("is everyone: nothing else starts", async () => {
    const { name } = await crowd([
      [CARLA, "c1"],
      [BRUNO, "b1"],
    ])
    await revoke(name, "*")
    await until(async () => !(await rows(name, "calls")).length, "all gone")
    await wait(50)
    expect(agents.speeches).toHaveLength(1)
  })
})

describe("the queue survives the room", () => {
  test("that crashes: the answer in the middle closes, and the ones waiting start", async () => {
    const { name } = await crowd([
      [CARLA, "c1"],
      [ANA, "a1"],
    ])
    await abort(name)
    const bruno = await ConversationTab.open(name, BRUNO)
    const { request } = await agents.turn(1)
    expect(request).toMatchObject({ by: CARLA, answers: ["c1", "a1"] })
    expect(await bruno.answered()).toMatchObject([
      { replyTo: "q", status: "interrupted", reason: "restart" },
    ])
    await until(() => !bruno.queue.length, "nobody waits")
  })

  test("that crashes empty: the alarm wakes it, and the queue goes on", async () => {
    const { name, tabs } = await crowd([[CARLA, "c1"]])
    for (const { ws } of tabs.values()) ws.close(1000)
    await wait(100)
    // While the alarm works there is none, and the next one is set at the end.
    const due = await until(
      () => inside(name, (_, state) => state.storage.getAlarm()),
      "an alarm",
    )
    expect(due).toBeLessThan(Date.now() + 61_000)
    await abortAllDurableObjects()
    await runDurableObjectAlarm(stubOf(name))
    expect((await agents.turn(1)).request).toMatchObject({ replyTo: "c1" })
  })

  test("that cannot open the answer: the call stays, and the alarm tries again", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const { name, ana, first } = await crowd([[CARLA, "c1"]])
    await inside(name, (sql) =>
      sql.exec(
        "CREATE TRIGGER broken BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'disk'); END",
      ),
    )
    first.finish()
    await until(() => ana.of("end").length, "ended")
    expect([ana.queue, ana.answering.size]).toEqual([[`c1 ${AGENT}`], 0])
    expect(errors.mock.calls.flat().join()).toContain("write-failed")
    errors.mockRestore()
    await inside(name, (sql) => sql.exec("DROP TRIGGER broken"))
    await until(() => runDurableObjectAlarm(stubOf(name)), "the alarm")
    expect((await agents.turn(1)).request).toMatchObject({ replyTo: "c1" })
  })

  test("and does not let it go cold", async () => {
    const { name, tabs, first } = await crowd([[CARLA, "c1"]])
    for (const { ws } of tabs.values()) ws.close(1000)
    expect(await expire(name)).toMatchObject({ expired: false })
    first.finish()
    ;(await agents.turn(1)).finish()
    await until(async () => (await expire(name)).expired, "expired")
  })

  test("that sleeps and wakes does not show again a queue that nobody has", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.post("hi", "m1")
    await ana.posted("m1")
    await until(() => api.log(name).length === 1, "delivered")
    await evictDurableObject(stubOf(name))
    ana.post("hi", "m2")
    await ana.posted("m2")
    expect(ana.of("waiting")).toEqual([])
  })
})

describe("deleting", () => {
  test("the conversation takes its queue along, and the slot goes to another", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const plan = await ConversationTab.open(name, ANA, {}, "plan")
    ana.ask("?", "q", [AGENT, REVIEWER, "agent:editor"])
    ana.ask("?", "q2")
    await ana.posted("q2")
    plan.ask("?", "p")
    await plan.posted("p")
    expect(plan.queue).toEqual([`p ${AGENT}`])
    await internal(name, "erase", { block: CHAT_BLOCK })
    const { request } = await agents.turn(3)
    expect(request).toMatchObject({ conversation: "plan", replyTo: "p" })
    await until(() => !plan.queue.length, "nobody waits")
    expect(await rows(name, "calls")).toHaveLength(1)
    await wait(50)
    expect(agents.speeches).toHaveLength(4)
  })

  test("the whole room lets nothing start", async () => {
    const { name } = await crowd([[CARLA, "c1"]])
    await internal(name, "erase", { at: Date.now() })
    await wait(100)
    expect(agents.speeches).toHaveLength(1)
  })
})

test("the API asks a busy agent: the message gets in, and waits its place in the queue", async () => {
  const { name, ana, first } = await crowd([])
  const asked = { id: "t1", actor: REVIEWER, by: CARLA, to: [AGENT] }
  expect((await sayAs(name, "review", asked)).status).toBe(200)
  await until(() => ana.queue.length, "waiting")
  expect(ana.waiting).toEqual([{ id: "t1", agent: AGENT, by: CARLA }])
  expect((await infoOf(name)).blocks[CHAT_BLOCK]).toMatchObject({ waiting: 1 })
  first.finish()
  expect((await agents.turn(1)).request).toMatchObject({ by: CARLA })
})
