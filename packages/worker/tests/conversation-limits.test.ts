import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AGENT, Agents, ConversationTab, rows } from "./conversation-peer.ts"
import { env, limit, mockApi, until, wiki } from "./harness.ts"

let agents: Agents
beforeEach(() => {
  agents = new Agents(mockApi())
})

const ANA = "user:ana"
const TRIO = [AGENT, "agent:reviewer", "agent:editor"]

describe("answers at the same time", () => {
  test("are three per person: the fourth waits, without blocking those of others", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const bruno = await ConversationTab.open(name, "user:bruno")
    for (let i = 0; i < 4; i++) ana.ask("?", `a${i}`, [`agent:a${i}`])
    expect(await ana.posted("a3")).toBe(4)
    await until(() => ana.queue.length, "waiting")
    expect(ana.queue).toEqual(["a3 agent:a3"])
    bruno.ask("?", "b0")
    await until(() => bruno.answering.size === 4, "bruno's turn")
    expect(await rows(name, "turns")).toHaveLength(4)
    ;(await agents.turn(0)).finish()
    const { request } = await agents.turn(4)
    expect(request).toMatchObject({ agent: "agent:a3", by: ANA, replyTo: "a3" })
    await until(() => !ana.queue.length, "nobody waits")
  })

  test("the ones an agent asks for count for the person it acts for", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const writer = await ConversationTab.open(name, AGENT, { by: ANA })
    ana.ask("?", "a0", TRIO.slice(0, 2))
    await ana.posted("a0")
    writer.ask("?", "r0", ["agent:editor", "agent:reader"])
    await writer.posted("r0")
    await until(() => ana.queue.length, "waiting")
    expect(ana.waiting).toEqual([{ id: "r0", agent: "agent:reader", by: ANA }])
    expect(await rows(name, "turns")).toHaveLength(3)
  })

  test("repeating a saved question is not another one: the number of the first comes back", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const again = async (times: number) => {
      ana.ask("?", "a0")
      const found = () => ana.of("posted").filter((f) => f.id === "a0")
      await until(() => found().length === times, `a0 posted ${times} times`)
      return found().map((f) => f.seq)
    }
    ana.ask("?", "a0")
    ana.ask("?", "a1")
    await ana.posted("a1")
    expect(await again(2)).toEqual([1, 1])
    expect(ana.queue).toEqual([`a1 ${AGENT}`])
    await limit(name, { maxDayBytes: 10 })
    ana.post("new", "a4")
    expect(await ana.refused("a4")).toBe("day")
    expect(await again(3)).toEqual([1, 1, 1])
    expect([ana.of("refused").length, agents.speeches.length]).toEqual([1, 1])
  })

  test("are ten per conversation", async () => {
    const name = wiki()
    const tabs = await Promise.all(
      [0, 1, 2, 3].map((i) => ConversationTab.open(name, `user:p${i}`)),
    )
    const [first, second, third, last] = tabs
    for (const [i, tab] of [first, second, third].entries()) {
      tab?.ask("?", undefined, [`agent:a${i}`, `agent:b${i}`, `agent:c${i}`])
      await until(() => tab?.of("posted").length, "asked")
    }
    last?.ask("?", "x", ["agent:x1", "agent:x2"])
    expect(await last?.posted("x")).toBe(4)
    await until(() => last?.queue.length, "waiting")
    expect(last?.queue).toEqual(["x agent:x2"])
    expect(await rows(name, "turns")).toHaveLength(10)
  })
})

describe("what leaves the room for the log and the metrics", () => {
  const points: AnalyticsEngineDataPoint[] = []
  const said: [string, string][] = []

  beforeEach(() => {
    points.length = 0
    said.length = 0
    for (const level of ["info", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation((line) => {
        said.push([level, String(line)])
      })
    vi.spyOn(env.METRICS, "writeDataPoint").mockImplementation((p = {}) => {
      points.push(p)
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const measured = (name: string) =>
    points
      .filter((p) => p.indexes?.[0] === "turn" && p.blobs?.[0] === name)
      .map((p) => [p.blobs?.[3], Number(p.doubles?.[1])])
  const lines = (name: string) =>
    said
      .filter(([, line]) => line.includes(name))
      .map(([level, line]) => [level, JSON.parse(line)] as const)
      .filter(([, line]) => line.ev !== "measure")

  test("each answer counts once, with its end and how long it took", async () => {
    const began = Date.now()
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const ends = [
      ["done", { type: "finish" }],
      ["silent", { type: "finish", parts: [] }],
      ["overloaded", { type: "error", code: "overloaded" }],
      ["cut", "damaged"],
    ] as const
    for (const [i, [outcome, line]] of ends.entries()) {
      ana.ask("?")
      const speech = await agents.turn(i)
      speech.say("hi")
      if (typeof line === "string") speech.raw(`${line}\n`)
      else speech.say(line)
      await until(() => measured(name).length === i + 1, outcome)
      expect(measured(name)[i]?.[0]).toBe(outcome)
    }
    ana.ask("?")
    const speech = await agents.turn(ends.length)
    await until(() => ana.answering.has(speech.request.turn), "started")
    ana.stop(speech.request.turn)
    await until(() => measured(name).length === 5, "stopped")
    expect(measured(name)[4]?.[0]).toBe("stopped")
    const times = measured(name).map(([, ms]) => Number(ms))
    expect(Math.min(...times)).toBeGreaterThanOrEqual(0)
    // One after the other, they add up to no more than the test.
    const total = times.reduce((sum, ms) => sum + ms, 0)
    expect(total).toBeLessThanOrEqual(Date.now() - began)
  })

  test("a failure is a warning, and never carries what someone wrote", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("Ana's secret", "q")
    const speech = await agents.turn()
    speech.say("the agent's secret")
    speech.raw('{"secret": of the line}\n')
    await ana.answered()
    const failed = lines(name).filter(([, l]) => l.ev === "turn-failed")
    expect(failed).toMatchObject([
      [
        "warn",
        { turn: speech.request.turn, status: "interrupted", reason: "cut" },
      ],
    ])
    expect(lines(name).some(([level]) => level === "error")).toBe(false)
    expect(JSON.stringify([said, points])).not.toContain("secret")
  })

  test("a good, silent or stopped answer warns nobody", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    await limit(name, {})
    ana.ask("?", "q", TRIO)
    const [done, silent, stopped] = [
      await agents.turn(0),
      await agents.turn(1),
      await agents.turn(2),
    ]
    done.say("hi")
    done.finish()
    silent.finish()
    ana.stop(stopped.request.turn)
    await until(() => measured(name).length === 3, "all ended")
    expect(lines(name)).toEqual([])
  })
})
