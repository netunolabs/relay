import { beforeEach, describe, expect, test } from "vitest"
import {
  AGENT,
  Agents,
  ConversationTab,
  rows,
  stateOf,
  text,
} from "./conversation-peer.ts"
import {
  abort,
  CHAT_BLOCK,
  expire,
  type FakeApi,
  limit,
  mockApi,
  sayAs,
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
const REVIEWER = "agent:reviewer"

/** An answer that failed, and its id. */
async function failed(name = wiki()) {
  const ana = await ConversationTab.open(name, ANA)
  const bruno = await ConversationTab.open(name, BRUNO)
  ana.ask("?", "q")
  const speech = await agents.turn()
  speech.say("I started, but", { type: "error", code: "model_failed" })
  await bruno.answered()
  return { name, ana, bruno, id: speech.request.turn }
}

/** Nothing started or is left waiting. */
async function nothing(name: string, turns: number) {
  await wait(50)
  expect(agents.speeches).toHaveLength(turns)
  expect((await stateOf(name)).waiting).toBeUndefined()
}

describe("asking again", () => {
  test("calls the agent once more, with the same question and on behalf of whoever asked again", async () => {
    const { name, ana, bruno, id } = await failed()
    bruno.retry(id)
    const again = await agents.turn(1)
    expect(again.request).toMatchObject({
      ...{ agent: AGENT, by: BRUNO, replyTo: "q" },
    })
    expect(again.request.turn).not.toBe(id)
    again.say("now it worked")
    again.finish()
    expect(await ana.answered(2)).toMatchObject([
      { id, by: ANA, status: "failed", replyTo: "q" },
      { by: BRUNO, status: "done", replyTo: "q", parts: text("now it worked") },
    ])
    // The question is not repeated in the conversation.
    expect((await stateOf(name)).messages.map((m) => m.seq)).toEqual([1, 2, 3])
    expect(await rows(name, "calls")).toEqual([])
  })

  test("for one that answered several questions asks the same ones", async () => {
    const { ana, bruno, id } = await failed()
    ana.retry(id)
    const second = await agents.turn(1)
    ana.ask("?", "a1")
    await ana.posted("a1")
    bruno.ask("?", "b1")
    await bruno.posted("b1")
    second.finish()
    const third = await agents.turn(2)
    ana.stop(third.request.turn)
    await ana.answered(2)
    ana.retry(third.request.turn)
    expect((await agents.turn(3)).request).toMatchObject({
      ...{ by: ANA, replyTo: "a1", answers: ["a1", "b1"] },
    })
  })

  test("two people at the same time ask only once", async () => {
    const { name, ana, bruno, id } = await failed()
    ana.retry(id)
    bruno.retry(id)
    await agents.turn(1)
    await nothing(name, 2)
  })

  test("with the agent busy, waits its place, in the order of the conversation", async () => {
    const { ana, bruno, id } = await failed()
    // A silent answer leaves no message: the one that failed is still the last.
    ana.ask("?", "a1")
    const second = await agents.turn(1)
    ana.ask("?", "a2")
    await ana.posted("a2")
    bruno.retry(id)
    await until(() => ana.queue.length === 2, "both wait")
    expect(ana.queue).toEqual([`q ${AGENT}`, `a2 ${AGENT}`])
    second.finish()
    expect((await agents.turn(2)).request).toMatchObject({
      ...{ by: BRUNO, replyTo: "q", answers: ["q", "a2"] },
    })
  })

  test("with the queue full is refused, and the connection goes on", async () => {
    const { name, bruno, id } = await failed()
    await sayAs(name, "?", { to: [AGENT] })
    for (let i = 0; i < 50; i++) await sayAs(name, "?", { to: [AGENT] })
    bruno.retry(id)
    expect(await bruno.refused(id)).toBe("busy")
    expect(bruno.of("refused")).toEqual([
      { t: "refused", block: CHAT_BLOCK, id, code: "busy" },
    ])
    expect(bruno.closed).toBeNull()
  })

  test("does not break the day limit", async () => {
    const { name, bruno, id } = await failed()
    await limit(name, { maxDayBytes: 10 })
    bruno.retry(id)
    expect(await bruno.refused(id)).toBe("day")
    await nothing(name, 1)
  })

  test("works after the room crashes, and after it comes back from the API", async () => {
    const { name, id } = await failed()
    await abort(name)
    const ana = await ConversationTab.open(name, ANA)
    ana.retry(id)
    const second = await agents.turn(1)
    second.say({ type: "error", code: "x" })
    await ana.answered(2)
    ana.ws.close(1000)
    await until(async () => (await expire(name)).expired, "cold")
    const bruno = await ConversationTab.open(name, BRUNO)
    bruno.retry(second.request.turn)
    expect((await agents.turn(2)).request).toMatchObject({
      ...{ by: BRUNO, replyTo: "q" },
    })
  })
})

describe("there is nothing to ask again", () => {
  test("in an answer that ended well, in a question or in an id that does not exist", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q")
    const speech = await agents.turn()
    const { turn } = speech.request
    ana.retry(turn)
    speech.say("done")
    speech.finish()
    await ana.answered()
    for (const id of [turn, "q", "nothing", "turn.nothing"]) ana.retry(id)
    await nothing(name, 1)
    expect(ana.closed).toBeNull()
  })

  test("in one that is no longer the agent's last", async () => {
    const { name, ana, id } = await failed()
    ana.ask("and now?", "a1")
    const second = await agents.turn(1)
    second.say("other")
    second.finish()
    await ana.answered(2)
    ana.retry(id)
    await nothing(name, 2)
  })

  test("but one from another agent, or what the API said for it, does not make it old", async () => {
    const { name, ana, id } = await failed()
    ana.ask("?", "r", [REVIEWER])
    const other = await agents.turn(1)
    other.say("mine")
    other.finish()
    await ana.answered(2)
    await sayAs(name, "a note", { id: "note" })
    ana.retry(id)
    expect((await agents.turn(2)).request).toMatchObject({ replyTo: "q" })
  })

  test("without saying which, or as a read-only person, the connection closes", async () => {
    const { name, ana, id } = await failed()
    ana.send({ t: "retry", conversation: "chat" })
    expect((await ana.out()).code).toBe(4400)
    const reader = await ConversationTab.open(name, "user:carla", {
      level: "read",
    })
    reader.retry(id)
    expect((await reader.out()).code).toBe(4405)
    await nothing(name, 1)
  })
})
