import { beforeEach, describe, expect, test } from "vitest"
import { configOf } from "../src/config.ts"
import {
  AGENT,
  Agents,
  ConversationTab,
  rows,
  savedOf,
  text,
  textOf,
} from "./conversation-peer.ts"
import {
  CHAT,
  env,
  type FakeApi,
  info,
  mockApi,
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
const tool = (data: unknown, id = "t1") => ({
  type: "data" as const,
  id,
  name: "tool",
  data,
})

describe("an answer", () => {
  test("shows up for everyone while it is written, and becomes the message with the same id", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const bruno = await ConversationTab.open(name, "user:bruno")
    ana.ask("count", "q")
    const speech = await agents.turn()
    speech.say("one ", "two ")
    await Promise.all([ana.heard("one two "), bruno.heard("one two ")])
    const [turn] = [...bruno.answering.values()]
    expect(turn).toMatchObject({ agent: AGENT, by: ANA, replyTo: "q" })
    speech.say("three")
    speech.finish()
    const [answer] = await bruno.answered()
    expect(answer).toMatchObject({
      id: turn?.id,
      seq: 2,
      actor: AGENT,
      by: ANA,
      status: "done",
      parts: text("one two three"),
      replyTo: "q",
    })
    expect(answer).not.toHaveProperty("reason")
    await until(() => ana.answers.length, "ana too")
    expect(ana.list).toEqual(bruno.list)
    expect([ana.answering.size, ana.gaps, bruno.gaps]).toEqual([0, 0, 0])
    expect(await rows(name, "turns")).toEqual([])
  })

  test("carries who answered, and on whose behalf, all the way to the API", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q")
    const speech = await agents.turn()
    speech.say("done")
    speech.finish()
    await until(() => api.log(name).length === 2, "delivered")
    const [asked, answer] = api.log(name)
    expect([asked?.actor, asked?.by]).toEqual([ANA, null])
    expect(savedOf(asked)).toMatchObject({ id: "q", to: [AGENT] })
    expect([answer?.actor, answer?.by]).toEqual([AGENT, ANA])
    expect(savedOf(answer)).toEqual({
      id: speech.request.turn,
      parts: text("done"),
      status: "done",
      replyTo: "q",
    })
  })

  test("from an agent that asked another is still on behalf of the person", async () => {
    const name = wiki()
    const reviewer = await ConversationTab.open(name, "agent:reviewer", {
      by: "user:carla",
    })
    reviewer.ask("?")
    const speech = await agents.turn()
    expect(speech.request).toMatchObject({ agent: AGENT, by: "user:carla" })
    speech.say("done")
    speech.finish()
    await until(() => api.log(name).length === 2, "delivered")
    expect(api.log(name).map((e) => [e.actor, e.by])).toEqual([
      ["agent:reviewer", "user:carla"],
      [AGENT, "user:carla"],
    ])
  })

  test("from two agents to the same message is two, each with its own id", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("who?", "q", [AGENT, "agent:reviewer"])
    const writer = await agents.turnOf(AGENT)
    const reviewer = await agents.turnOf("agent:reviewer")
    writer.say("me")
    reviewer.say("me too")
    await Promise.all([ana.heard("me"), ana.heard("me too")])
    reviewer.finish()
    await ana.answered()
    writer.finish()
    const answers = await ana.answered(2)
    expect(answers.map((m) => [m.actor, textOf(m.parts), m.replyTo])).toEqual([
      ["agent:reviewer", "me too", "q"],
      [AGENT, "me", "q"],
    ])
    expect(ana.gaps).toBe(0)
  })

  test("keeps text and tools in order, and the same id replaces what was there", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("search")
    const speech = await agents.turn()
    speech.say("will ", "search", tool("running"))
    await ana.heard("will search[tool]")
    speech.say("found", tool("done"), "!")
    speech.finish()
    const parts = [
      { type: "text", text: "will search" },
      tool("done"),
      { type: "text", text: "found!" },
    ]
    const [answer] = await ana.answered()
    expect(answer?.parts).toEqual(parts)
  })

  test("on the screen, the frames build the same as what the room saves", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("a lot")
    const speech = await agents.turn()
    const began = Date.now()
    for (let i = 0; i < 60; i++) {
      const id = `t${i % 4}`
      speech.say(...(i % 5 ? [`${i} `] : [tool(i, id), `${i};`, tool(-i, id)]))
      await wait(3)
    }
    const shown = await until(
      () =>
        [...ana.answering.values()].find((turn) =>
          textOf(turn.parts).endsWith("59 "),
        ),
      "all shown",
    )
    const frames = ana.of("turn").length
    // Never one per piece: each frame gathers what is said for a while.
    const { frameMs } = configOf(env).limits
    expect(frames).toBeLessThanOrEqual(1 + (Date.now() - began) / frameMs)
    expect([ana.gaps, frames > 3]).toEqual([0, true])
    speech.finish()
    const [answer] = await ana.answered()
    expect(shown.parts).toEqual(answer?.parts)
  })

  test("does not break a character cut between two pieces from the network", async () => {
    const ana = await ConversationTab.open(wiki(), ANA)
    ana.ask("?")
    const speech = await agents.turn()
    const line = `${JSON.stringify({ type: "text", delta: "a😀ç" })}\n`
    for (const byte of new TextEncoder().encode(line))
      speech.raw(new Uint8Array([byte]))
    speech.finish()
    const [answer] = await ana.answered()
    expect(textOf(answer?.parts)).toBe("a😀ç")
  })

  test("accepts blank lines, signs of life and types it does not know", async () => {
    const ana = await ConversationTab.open(wiki(), ANA)
    ana.ask("?")
    const speech = await agents.turn()
    speech.raw("\n\r\n")
    speech.say({ type: "ping" }, { type: "trace", x: 1 }, "hi")
    speech.raw('{"type":"finish"}')
    speech.close()
    const [answer] = await ana.answered()
    expect(answer).toMatchObject({ status: "done", parts: text("hi") })
  })
})

describe("the request to the API", () => {
  test("carries what the API has not confirmed yet, in order, and the question last", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.post("confirmed", "0")
    await ana.posted("0")
    await until(async () => (await info(name)).pending === 0, "delivered")
    api.sync = "down"
    ana.post("first", "1")
    ana.post("second", "2")
    ana.ask("question", "3")
    const { request } = await agents.turn()
    expect(request).toMatchObject({
      ...{
        room: name,
        conversation: CHAT,
        agent: AGENT,
        by: ANA,
        replyTo: "3",
      },
    })
    expect(request).not.toHaveProperty("answers")
    expect(request).not.toHaveProperty("after")
    expect(request.turn).toMatch(/^turn\.[0-9a-f-]{36}$/)
    expect(request.messages.map((m) => [m.id, m.seq])).toEqual([
      ["1", 2],
      ["2", 3],
      ["3", 4],
    ])
    expect(request.messages.at(-1)).toMatchObject({
      actor: ANA,
      by: null,
      parts: text("question"),
      status: "done",
      to: [AGENT],
    })
  })

  test("carries the last 50 at most", async () => {
    api.sync = "down"
    const ana = await ConversationTab.open(wiki(), ANA)
    for (let i = 0; i < 60; i++) ana.post(`${i}`, `m${i}`)
    ana.ask("question", "q")
    const { messages } = (await agents.turn()).request
    expect(messages).toHaveLength(50)
    expect(messages.map((m) => m.seq)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 12),
    )
    expect(messages.at(-1)?.id).toBe("q")
  })

  test("carries 4 MB at most, with the newest ones and the question", async () => {
    api.sync = "down"
    const ana = await ConversationTab.open(wiki(), ANA)
    for (let i = 0; i < 40; i++) ana.post("漢".repeat(45_000), `m${i}`)
    ana.ask("question", "q")
    const { messages } = (await agents.turn()).request
    const sizes = messages.map(
      (m) => new TextEncoder().encode(JSON.stringify(m.parts)).length,
    )
    const [oldest = 0] = sizes
    const total = sizes.reduce((sum, size) => sum + size, 0)
    expect(total).toBeLessThanOrEqual(4_000_000)
    expect(total + oldest).toBeGreaterThan(4_000_000)
    expect(messages.map((m) => m.seq)).toEqual(
      messages.map((_, i) => 42 - messages.length + i),
    )
    expect(messages.at(-1)?.id).toBe("q")
  })
})

describe("someone who arrives midway", () => {
  test("gets the answer so far, and then only what is missing", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("count", "q")
    const speech = await agents.turn()
    speech.say("one ")
    speech.say("two ")
    await ana.heard("one two ")
    const late = await ConversationTab.open(name, "user:bruno")
    expect(late.list.map((m) => m.id)).toEqual(["q"])
    expect([...late.answering.values()].map((l) => textOf(l.parts))).toEqual([
      "one two ",
    ])
    speech.say("three")
    await late.heard("one two three")
    speech.finish()
    expect(textOf((await late.answered())[0]?.parts)).toBe("one two three")
    expect(late.gaps).toBe(0)
  })

  test("does not get twice what was still to go out, nor a piece before the start", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("count")
    const speech = await agents.turn()
    const talking = setInterval(() => speech.say("x"), 3)
    const late = await Promise.all(
      Array.from({ length: 12 }, async (_, i) => {
        await wait(i * 7)
        return ConversationTab.open(name, `user:p${i}`)
      }),
    )
    clearInterval(talking)
    speech.say("!")
    const shown = (p: ConversationTab) =>
      [...p.answering.values()].map((l) => textOf(l.parts))
    await until(
      () => [ana, ...late].every((p) => shown(p)[0]?.endsWith("!")),
      "all shown",
    )
    for (const p of late) expect(shown(p)).toEqual(shown(ana))
    speech.finish()
    const [answer] = await ana.answered()
    await until(() => late.every((p) => p.answers.length), "all answered")
    for (const p of [ana, ...late]) {
      expect(p.frames.slice(0, 2).map((f) => f.t)).toEqual([
        "init",
        "conversation",
      ])
      expect(p.gaps).toBe(0)
      expect(p.list).toEqual(ana.list)
    }
    expect(textOf(answer?.parts)).toMatch(/^x+!$/)
  })
})
