import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { type App, openApp, openStage, type Stage } from "./stage.ts"
import { until } from "./tab.ts"

describe("an API that fails on request", { timeout: 40_000 }, () => {
  let app: App
  let stage: Stage
  beforeAll(async () => {
    app = await openApp()
    stage = await openStage({ api: app.api })
    app.serve(stage.relay)
  }, 60_000)
  afterAll(async () => {
    await stage.stop()
    app.stop()
  })
  afterEach(() => stage.chaos.provoke({ do: "clear" }))

  const provoke = (ask: Record<string, unknown>) =>
    stage.chaos.provoke({ do: "api", ...ask })
  const syncs = () => app.seen.filter((path) => path.endsWith("/sync")).length
  const outcomes = (room: string) =>
    stage.measured
      .filter((one) => one.of === "sync" && one.room === room)
      .map(({ outcome }) => outcome)
  const texts = (room: string) =>
    app
      .kept(room)
      .map(({ parts }) => parts.map((p) => "text" in p && p.text).join(""))

  /** Both people in a conversation, and what each one says after the fault. */
  async function talk(room: string) {
    const [ana, bia] = await stage.pair(room)
    const [mine, hers] = await Promise.all([ana.chat(), bia.chat()])
    const say = async () => {
      mine.conversation.post({ text: "from ana" })
      hers.conversation.post({ text: "from bia" })
      await until(() => hers.said.length === 2, "bia reads both")
      await until(() => mine.said.length === 2, "ana reads both")
    }
    const isKept = () => app.kept(room).length === 2
    const phases = () => [ana.phase, bia.phase]
    return { say, isKept, phases }
  }

  test("with a status, nothing reaches it, and the room delivers when the fault is over", async () => {
    const { say, isKept, phases } = await talk("away")
    const before = syncs()
    const { said, faults } = await provoke({ route: "sync", how: "status" })
    expect(said).toMatch(/^sync answers 503.+until you clear it$/)
    expect(faults).toMatchObject([{ do: "api", route: "sync", until: null }])
    await say()
    await until(() => outcomes("away").length > 1, "the room tries again")
    expect([syncs(), app.kept("away")]).toEqual([before, []])
    expect(phases()).toEqual(["live", "live"])

    await stage.chaos.provoke({ do: "clear" })
    await until(isKept, "the delivery", 15_000)
    expect(texts("away").toSorted()).toEqual(["from ana", "from bia"])
  })

  test("with a lost answer, it saves, and the room sends again without doubling anything", async () => {
    const { say, isKept } = await talk("lost")
    const before = syncs()
    await provoke({ route: "sync", how: "lost", times: 1 })
    await say()
    await until(isKept, "the API saves")
    await until(() => outcomes("lost").includes("stored"), "the room knows")
    expect(syncs() - before).toBeGreaterThan(1)
    expect(outcomes("lost")[0]).not.toBe("stored")
    expect(texts("lost")).toHaveLength(2)
    expect(
      (await stage.info("lost")).blocks["conversation:chat"]?.pending,
    ).toBe(0)
  })

  test("when it is slow, the room waits, and the writers do not notice", async () => {
    const { say, isKept, phases } = await talk("slow")
    await provoke({ route: "sync", how: "slow", ms: 1_500 })
    await say()
    await until(isKept, "the delivery")
    const first = await until(
      () =>
        stage.measured.find(({ of, room }) => of === "sync" && room === "slow"),
      "the room knows",
    )
    expect(first.ms).toBeGreaterThan(1_400)
    expect(first.outcome).toBe("stored")
    expect(phases()).toEqual(["live", "live"])
  })

  test("when it is too slow, says that the room gives up before the API gets the call", async () => {
    const slow = async (route: string, ms: number) =>
      (await provoke({ route, how: "slow", ms })).said
    expect(await slow("sync", 20_000)).toContain("gives up on sync after 15 s")
    expect(await slow("*", 20_000)).toContain("state, sync and snapshot")
    for (const said of [await slow("sync", 14_000), await slow("turn", 20_000)])
      expect(said).not.toContain("gives up")
  })

  test("only the chosen route fails, and only for the chosen time", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout")
    const asked = provoke({
      ...{ route: "state", how: "status", status: 500, for: 60_000 },
    })
    const [timer] = timers.mock.calls
    timers.mockRestore()
    expect(timer?.[1]).toBe(60_000)
    await asked
    const [ana] = await stage.pair("state-only")
    const mine = await ana.chat()
    expect(mine.conversation.get().error).toBe("unavailable")
    expect(stage.chaos.faults()).toHaveLength(1)
    // The time is up. A real limit could end before the conversation asks for its state.
    timer?.[0]()
    expect(stage.chaos.faults()).toEqual([])
    await until(
      () => mine.conversation.get().error === null,
      "the conversation opens",
    )
    mine.conversation.post({ text: "from ana" })
    await until(() => app.kept("state-only").length === 1, "the delivery")
  })

  test("the fault of one route wins over the fault of all routes", async () => {
    await provoke({ route: "*", how: "status", status: 500 })
    await provoke({ route: "sync", how: "status", status: 429, times: 1 })
    const breaks = () => stage.outbound.breaks("sync")
    expect(breaks()).toEqual({ how: "status", status: 429 })
    expect(breaks()).toEqual({ how: "status", status: 500 })
    expect(stage.outbound.breaks("turn")).toEqual({
      how: "status",
      status: 500,
    })
  })
})

describe("an agent that fails on request, in embedded mode", {
  timeout: 40_000,
}, () => {
  let stage: Stage
  beforeAll(async () => {
    stage = await openStage()
  }, 60_000)
  afterAll(() => stage.stop())

  test("the room tries again, and gives up on an agent that never answers without losing the question", async () => {
    const [ana, bia] = await stage.pair("agent")
    const [mine, hers] = await Promise.all([ana.chat(), bia.chat()])
    const replies = () =>
      hers.conversation
        .get()
        .messages.filter(({ actor }) => actor === "agent:echo")
    const ask = (text: string) =>
      mine.conversation.post({ text, to: ["agent:echo"] })
    const broken = { do: "api", route: "turn", how: "lost" }

    await stage.chaos.provoke({ ...broken, times: 1 })
    ask("hi")
    await until(() => replies()[0], "the answer, on the second try", 20_000)
    expect(stage.chaos.faults()).toEqual([])
    expect([replies()[0]?.status, hers.said[1]]).toEqual([
      "done",
      expect.stringContaining("You said: hi"),
    ])

    await stage.chaos.provoke(broken)
    ask("and now")
    await until(() => replies()[1], "the room gives up", 20_000)
    expect(replies()[1]?.status).not.toBe("done")
    await stage.chaos.provoke({ do: "clear" })
    ask("once more")
    await until(
      () => replies()[2]?.status === "done",
      "the third answer",
      20_000,
    )
    expect(mine.said).toEqual(hers.said)
  })

  test("there is no API to fail: the relay itself keeps the rooms", async () => {
    const asked = stage.chaos.provoke({ do: "api", route: "sync", how: "lost" })
    await expect(asked).rejects.toThrow("embedded keeps the rooms")
    expect(stage.chaos.faults()).toEqual([])
  })
})
