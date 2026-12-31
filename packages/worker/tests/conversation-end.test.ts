import {
  Close,
  charsOf,
  MAX_ANSWER_CHARS,
  MAX_LINE_CHARS,
} from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import type { RoomLimits } from "../src/limits.ts"
import {
  Agents,
  ConversationTab,
  rows,
  type Speech,
  savedOf,
  stateOf,
  text,
  textOf,
} from "./conversation-peer.ts"
import {
  CHAT,
  type FakeApi,
  limit,
  mockApi,
  until,
  wait,
  wiki,
} from "./harness.ts"
import { holdLongTimers, type LongTimers } from "./long-timers.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})

const ANA = "user:ana"

/** A question from Ana, with the answer already started. */
async function asking(change: Partial<RoomLimits> = {}, said = "so far") {
  const name = wiki()
  const ana = await ConversationTab.open(name, ANA)
  await limit(name, change)
  ana.ask("?", "q")
  const speech = await agents.turn()
  if (said) {
    speech.say(said)
    await ana.heard(said)
  }
  return { name, ana, speech }
}

describe("the answer ends", () => {
  test("with what the agent sends at the end, in place of what it said", async () => {
    const { ana, speech } = await asking()
    speech.finish(text("better this way"))
    expect(await ana.answered()).toMatchObject([
      { status: "done", parts: text("better this way") },
    ])
    await until(() => speech.cancelled, "hung up")
  })

  test.each<[string, (s: Speech) => void]>([
    ["without saying anything", (s) => s.finish()],
    [
      "with only white space",
      (s) => {
        s.say(" \n", "")
        s.finish()
      },
    ],
    [
      "taking back what it said",
      (s) => {
        s.say("hm")
        s.finish([])
      },
    ],
  ])("%s, and is gone without leaving a message", async (_, end) => {
    const { name, ana, speech } = await asking({}, "")
    end(speech)
    await until(() => ana.of("end").length, "ended")
    const { turn: id } = speech.request
    expect(ana.of("end")).toEqual([{ t: "end", conversation: CHAT, id }])
    expect([ana.answering.size, ana.list.length]).toEqual([0, 1])
    expect(await rows(name, "turns")).toEqual([])
    ana.post("continue", "2")
    expect(await ana.posted("2")).toBe(2)
  })

  test("with null parts at the end, and what the agent said counts", async () => {
    const { ana, speech } = await asking()
    speech.say({ type: "finish", parts: null })
    expect(await ana.answered()).toMatchObject([
      { status: "done", parts: text("so far") },
    ])
  })

  test("with thousands of parts at the end, and all of them stay", async () => {
    const { ana, speech } = await asking()
    const parts = Array.from({ length: 1_200 }, (_, i) => ({
      ...{ type: "data" as const, id: `t${i}`, name: "tool" },
      data: i,
    }))
    speech.say(...parts)
    speech.finish(parts)
    expect(await ana.answered()).toMatchObject([{ status: "done", parts }])
  })

  test("with the agent's error, and what it said stays", async () => {
    const { name, ana, speech } = await asking()
    speech.say({ type: "error", code: "overloaded" })
    const failed = {
      status: "failed",
      reason: "overloaded",
      parts: text("so far"),
    }
    expect(await ana.answered()).toMatchObject([failed])
    await until(() => speech.cancelled, "hung up")
    await until(() => api.log(name).length === 2, "delivered")
    expect(savedOf(api.log(name)[1])).toMatchObject(failed)
  })

  test.each<[string, (s: Speech) => void]>([
    ["the answer closes without an end", (s) => s.close()],
    ["the network goes down", (s) => s.fail()],
    ["a damaged line comes", (s) => s.raw("this is not json\n")],
  ])("when %s: what arrived stays, and nobody asks again", async (_, end) => {
    const { ana, speech } = await asking()
    end(speech)
    expect(await ana.answered()).toMatchObject([
      { status: "interrupted", reason: "cut", parts: text("so far") },
    ])
    await wait(1_200)
    expect(agents.speeches).toHaveLength(1)
  })

  test("a damaged line hangs up on the agent", async () => {
    const { speech } = await asking()
    speech.raw("{\n")
    await until(() => speech.cancelled, "hung up")
  })
})

describe("the deadline", () => {
  const QUIET = 30_000
  /** Lets time pass, up to 1 ms before the agent has been silent for too long. */
  const almostQuiet = async (clock: LongTimers, name: string) => {
    await clock.pass(QUIET - 1, name)
    expect((await stateOf(name)).answering).toHaveLength(1)
  }
  /** The agent gives a sign of life, and the room hears it. */
  const ping = async (clock: LongTimers, speech: Speech) => {
    const heard = () => clock.timeouts.filter((ms) => ms === QUIET).length
    const before = heard()
    speech.say({ type: "ping" })
    await until(() => heard() > before, "heard")
  }

  test("of silence cuts a quiet agent", async () => {
    const clock = holdLongTimers()
    const { name, ana, speech } = await asking({ turnQuietMs: QUIET })
    await almostQuiet(clock, name)
    await clock.pass(1, name)
    expect(await ana.answered()).toMatchObject([
      { status: "interrupted", reason: "quiet", parts: text("so far") },
    ])
    await until(() => speech.cancelled, "hung up")
  })

  test("of silence starts over at each sign of life", async () => {
    const clock = holdLongTimers()
    const { name, ana, speech } = await asking({ turnQuietMs: QUIET })
    for (let i = 0; i < 8; i++) {
      await almostQuiet(clock, name)
      await ping(clock, speech)
    }
    speech.finish()
    expect((await ana.answered())[0]?.status).toBe("done")
  })

  test("of silence applies before the first word, with the API silent", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    await limit(name, { turnQuietMs: 200 })
    let signal: AbortSignal | null = null
    api.on.set("turn", (_, request) => {
      signal = request.signal
      return new Promise(() => {})
    })
    ana.ask("?")
    expect(await ana.answered()).toMatchObject([
      { status: "interrupted", reason: "quiet", parts: [] },
    ])
    await until(() => signal, "asked")
    expect(signal).toMatchObject({ aborted: true })
  })

  test("in total cuts an agent that only gives signs of life", async () => {
    const clock = holdLongTimers()
    const change = { turnQuietMs: QUIET, turnMaxMs: 3.5 * QUIET }
    const { name, ana, speech } = await asking(change)
    for (let i = 0; i < 3; i++) {
      await almostQuiet(clock, name)
      await ping(clock, speech)
    }
    await clock.pass(QUIET - 1, name)
    expect(await ana.answered()).toMatchObject([
      { status: "interrupted", reason: "too_long", parts: text("so far") },
    ])
    await until(() => speech.cancelled, "hung up")
  })
})

describe("an answer that is too big", () => {
  const TOO_BIG = { status: "interrupted", reason: "too_big" }
  const full = charsOf(text("")) // only the frame

  test("keeps what fitted, without breaking a character", async () => {
    const { name, ana, speech } = await asking({}, "")
    speech.say("漢".repeat(MAX_ANSWER_CHARS - full - 4))
    speech.say(`a"😀${"z".repeat(100)}`)
    const [answer] = await ana.answered()
    expect(answer).toMatchObject(TOO_BIG)
    expect(textOf(answer?.parts).slice(-3)).toBe('漢a"')
    expect(charsOf(answer?.parts ?? [])).toBe(MAX_ANSWER_CHARS - 1)
    await until(() => speech.cancelled, "hung up")
    await until(() => api.log(name).length === 2, "delivered")
    expect(savedOf(api.log(name)[1]).parts).toEqual(answer?.parts)
  })

  test("with text that grows in JSON also respects the limit", async () => {
    const { ana, speech } = await asking({}, "")
    for (let i = 0; i < 6; i++) speech.say('"\n'.repeat(25_000))
    const [answer] = await ana.answered()
    expect(answer).toMatchObject(TOO_BIG)
    const chars = charsOf(answer?.parts ?? [])
    expect(MAX_ANSWER_CHARS - chars).toBeLessThan(2)
    expect(chars).toBeLessThanOrEqual(MAX_ANSWER_CHARS)
  })

  test("because of data that does not fit, keeps all the rest", async () => {
    const { ana, speech } = await asking()
    const data = "y".repeat(MAX_ANSWER_CHARS)
    speech.say({ type: "data", id: "t", name: "tool", data })
    expect(await ana.answered()).toMatchObject([
      { ...TOO_BIG, parts: text("so far") },
    ])
  })

  test("is cut at the end too", async () => {
    const { ana, speech } = await asking()
    speech.finish([
      { type: "data", id: "t", name: "tool", data: 1 },
      ...text("w".repeat(MAX_ANSWER_CHARS)),
    ])
    const [answer] = await ana.answered()
    expect(answer).toMatchObject(TOO_BIG)
    expect(answer?.parts).toHaveLength(2)
    expect(charsOf(answer?.parts ?? [])).toBe(MAX_ANSWER_CHARS)
  })

  test("on an endless line, does not fill the memory of the room", async () => {
    const { ana, speech } = await asking()
    const piece = "k".repeat(100_000)
    for (let i = 0; i <= MAX_LINE_CHARS / piece.length; i++) speech.raw(piece)
    expect(await ana.answered()).toMatchObject([
      { ...TOO_BIG, parts: text("so far") },
    ])
    await until(() => speech.cancelled, "hung up")
  })
})

describe("stopping an answer", () => {
  test("any person who writes can stop it, and their name stays", async () => {
    const { name, speech } = await asking()
    const bruno = await ConversationTab.open(name, "user:bruno")
    bruno.stop(speech.request.turn)
    const [answer] = await bruno.answered()
    expect(answer).toMatchObject({
      status: "stopped",
      stoppedBy: "user:bruno",
      parts: text("so far"),
    })
    expect(answer).not.toHaveProperty("reason")
    await until(() => speech.cancelled, "hung up")
    speech.say("late")
    await wait(50)
    expect((await rows(name, "log")).length).toBe(2)
  })

  test("that has already ended, or never existed, does nothing", async () => {
    const { name, ana, speech } = await asking()
    speech.finish()
    await ana.answered()
    ana.stop(speech.request.turn)
    ana.stop("turn.other")
    ana.post("continue", "2")
    expect(await ana.posted("2")).toBe(3)
    expect(ana.answers[0]?.status).toBe("done")
    expect((await rows(name, "log")).length).toBe(3)
  })

  test("without saying which closes with `bad_message`", async () => {
    const ana = await ConversationTab.open(wiki(), ANA)
    ana.send({ t: "stop", conversation: CHAT })
    expect((await ana.out()).code).toBe(Close.bad_message)
  })
})

describe("the id of an answer", () => {
  test("cannot be taken by someone who writes in the conversation", async () => {
    const { name, ana, speech } = await asking()
    const eve = await ConversationTab.open(name, "user:eve")
    eve.post("fake answer", speech.request.turn)
    expect((await eve.out()).code).toBe(Close.bad_message)
    speech.finish()
    await ana.answered()
    expect(ana.texts).toEqual(["?", "so far"])
  })
})
