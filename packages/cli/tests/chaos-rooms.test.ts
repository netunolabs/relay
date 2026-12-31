import {
  afterAll,
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"
import { Rooms } from "../src/chaos/rooms.ts"
import type { ChaosAsk } from "../src/inspect/protocol.ts"
import { type App, openApp, openStage, type Stage } from "./stage.ts"
import { type Chat, phasesOf, type Tab, type Text, until } from "./tab.ts"

interface Pair {
  ana: Tab
  bia: Tab
  text: Text
  hers: Text
  chat: Chat
  /** What ana saw of their own connection. */
  phases: string[]
}

async function writing(stage: Stage, room: string): Promise<Pair> {
  const [ana, bia] = await stage.pair(room)
  const [text, hers, chat] = await Promise.all([
    ...([ana.text(), bia.text(), ana.chat()] as const),
  ])
  text.write("before")
  chat.conversation.post({ text: "before" })
  await until(() => hers.read().includes("before"), "bia reads it")
  return { ana, bia, text, hers, chat, phases: phasesOf(ana) }
}

/** Whether the room has nothing left to deliver. Its next alarm is a minute away. */
async function isCalm(stage: Stage, room: string): Promise<boolean> {
  const { blocks } = await stage.info(room)
  return Object.values(blocks).every(({ pending }) => pending === 0)
}

/** Writes after the fault, and checks that both have everything and that all was delivered. */
async function nothingLost(
  stage: Stage,
  room: string,
  { ana, bia, text, hers, chat }: Pair,
) {
  const areIn = () => ana.phase === "live" && bia.phase === "live"
  await until(areIn, "both are back")
  text.write(" after")
  chat.conversation.post({ text: "after" })
  await until(() => hers.read().includes("before after"), "bia reads the rest")
  await until(async () => {
    const { blocks } = await stage.info(room)
    const all = [blocks.doc, blocks["conversation:chat"]]
    return all.every((block) => block?.pending === 0)
  }, "everything is delivered")
  const theirs = await bia.chat()
  expect([chat.said, theirs.said]).toEqual(Array(2).fill(["before", "after"]))
  expect(ana.others).toEqual(["bia"])
}

describe("what you can do to a room", { timeout: 40_000 }, () => {
  let stage: Stage
  beforeAll(async () => {
    stage = await openStage()
  }, 60_000)
  afterAll(() => stage.stop())

  const act = async (ask: ChaosAsk) =>
    (await stage.chaos.provoke({ ...ask })).said

  test("hibernate unloads it from memory, and nobody drops", async () => {
    const pair = await writing(stage, "winter")
    // A delivery between the two calls would wake it.
    await until(() => isCalm(stage, "winter"), "everything is delivered")
    const { bootedAt } = await stage.info("winter")
    const said = await act({ do: "hibernate", room: "winter" })
    expect(said).toBe("winter hibernated, with its connections open")
    expect(await act({ do: "hibernate", room: "winter" })).toContain(
      "was not in memory",
    )
    await nothingLost(stage, "winter", pair)
    const after = await stage.info("winter")
    expect(after.bootedAt).toBeGreaterThan(bootedAt)
    expect(after.connections).toBe(2)
    expect(pair.phases).toEqual(["live"])
  })

  const frozenIn = (room: string) =>
    stage.lines.all.flatMap((line) =>
      line.room === room ? [line.isFrozen] : [],
    )

  test("nobody can talk to it while it leaves memory", async () => {
    const room = "silent"
    const pair = await writing(stage, room)
    await until(() => isCalm(stage, room), "everything is delivered")
    const { engine } = stage
    const sleep = engine.hibernate.bind(engine)
    const seen: boolean[][] = []
    vi.spyOn(engine, "hibernate").mockImplementation((kind, id) => {
      if (kind === "Room") seen.push(frozenIn(room))
      return sleep(kind, id)
    })
    onTestFinished(() => void vi.restoreAllMocks())
    for (const ask of [
      { do: "hibernate", room },
      { do: "alarm", room, how: "hurry" },
      { do: "deploy", immediate: false },
    ] as const) {
      seen.length = 0
      await act(ask)
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.flat()).not.toContain(false)
      expect(frozenIn(room)).toEqual([false, false])
    }
    await nothingLost(stage, room, pair)
  })

  test("one that takes long to sleep keeps nobody waiting", async () => {
    const room = "slow"
    const { text, hers } = await writing(stage, room)
    let wake = () => {}
    vi.spyOn(stage.engine, "hibernate").mockImplementation(async () => {
      await new Promise<void>((done) => (wake = done))
      return "busy"
    })
    onTestFinished(() => void vi.restoreAllMocks())
    const asked = act({ do: "hibernate", room })
    await until(() => frozenIn(room).every(Boolean), "the door closes")
    text.write(" midway")
    await until(() => hers.read().includes("midway"), "bia reads it")
    wake()
    expect(await asked).toContain("hibernates when it ends")
  })

  test("crash closes every connection, and everyone comes back", async () => {
    const pair = await writing(stage, "falls")
    const { bootedAt } = await stage.info("falls")
    await act({ do: "crash", room: "falls" })
    await until(() => pair.phases.includes("offline"), "ana drops")
    await nothingLost(stage, "falls", pair)
    expect((await stage.info("falls")).bootedAt).toBeGreaterThan(bootedAt)
    expect(pair.phases).toEqual(["live", "offline", "live"])
  })

  test("cool down deletes its copy with people inside, and the archive brings it back", async () => {
    const pair = await writing(stage, "cools")
    const loads = () =>
      stage.measured.filter(({ of, room }) => of === "load" && room === "cools")
    // The doc and the conversation. The measures come through the log, which can lag behind.
    await until(() => loads().length === 2, "the first load")
    const said = await act({ do: "cool", room: "cools" })
    expect(said).toContain("2 connections come back")
    await nothingLost(stage, "cools", pair)
    await until(() => loads().length > 3, "the second load")
    expect(loads()).toHaveLength(4)
    expect(stage.lines.all.some(({ isFrozen }) => isFrozen)).toBe(false)
  })

  test("a regular deploy hibernates every room, and an immediate one crashes them all", async () => {
    const [one, two] = await Promise.all([
      ...([writing(stage, "deploy-1"), writing(stage, "deploy-2")] as const),
    ])
    const born = async () => {
      const all = await Promise.all(["deploy-1", "deploy-2"].map(stage.info))
      return all.map(({ bootedAt }) => bootedAt)
    }
    const areNewer = async (before: number[]) => {
      const after = await born()
      return after.every((at, i) => at > (before[i] ?? 0))
    }
    const first = await born()
    expect(await act({ do: "deploy", immediate: false })).toMatch(
      /^\d+ rooms hibernated/,
    )
    expect(await areNewer(first)).toBe(true)
    expect([one.phases, two.phases]).toEqual([["live"], ["live"]])

    const second = await born()
    const said = await act({ do: "deploy", immediate: true })
    expect(said).toMatch(/^the relay restarted, and \d+ connections dropped$/)
    for (const [room, pair] of [
      ["deploy-1", one] as const,
      ["deploy-2", two] as const,
    ]) {
      await until(() => pair.phases.includes("offline"), "ana drops")
      await nothingLost(stage, room, pair)
    }
    expect(await areNewer(second)).toBe(true)
  })

  test("crash with a time limit repeats every second until the limit", async () => {
    const pair = await writing(stage, "stubborn")
    const { crash } = Rooms.prototype
    const times: number[] = []
    const crashes = vi
      .spyOn(Rooms.prototype, "crash")
      .mockImplementation(function (this: Rooms, room) {
        times.push(performance.now())
        return crash.call(this, room)
      })
    onTestFinished(() => void vi.restoreAllMocks())
    const asked = { do: "crash", room: "stubborn", for: 2_500 }
    const { said, faults } = await stage.chaos.provoke(asked)
    expect(said).toContain("again every second, for 2.5 s")
    expect(faults).toMatchObject([{ do: "crash", room: "stubborn" }])
    await until(() => stage.chaos.faults().length === 0, "the time limit ends")
    const ends = () => crashes.mock.settledResults.map(({ type }) => type)
    await until(() => !ends().includes("incomplete"), "the last crash ends")
    const count = times.length
    expect(count).toBeGreaterThan(1)
    expect(new Set(ends())).toEqual(new Set(["fulfilled"]))
    const gaps = times.slice(1).map((at, i) => at - (times[i] ?? 0))
    expect(Math.min(...gaps)).toBeGreaterThan(990)
    await until(() => pair.phases.includes("offline"), "ana drops")
    await nothingLost(stage, "stubborn", pair)
    expect(times).toHaveLength(count)
  })

  test("a room that does not exist is an error, and is not created", async () => {
    const [ana] = await stage.pair("standing")
    for (const name of ["hibernate", "crash", "cool"]) {
      const asked = stage.chaos.provoke({ do: name, room: "mistake" })
      await expect(asked).rejects.toThrow(
        /there is no room "mistake" on this computer.+standing/,
      )
    }
    const id = await stage.engine.idOf("Room", "mistake")
    expect(stage.engine.idsOf("Room")).not.toContain(id)
    expect(ana.phase).toBe("live")
  })
})

describe("a room that the API keeps", { timeout: 40_000 }, () => {
  let app: App
  let stage: Stage
  const ROOMS = ["kept", "stuck", "busy"]
  beforeAll(async () => {
    app = await openApp()
    stage = await openStage({ api: app.api })
    app.serve(stage.relay)
  }, 60_000)
  afterAll(async () => {
    await stage.stop()
    app.stop()
  })

  test("goes cold only after it delivers, and comes back from the API", async () => {
    const pair = await writing(stage, "kept")
    const loads = () =>
      app.seen.filter((path) => path.includes("/state")).length
    const before = loads()
    await stage.chaos.provoke({ do: "cool", room: "kept" })
    expect(app.kept("kept")).toHaveLength(1)
    await nothingLost(stage, "kept", pair)
    expect(loads() - before).toBe(2)
  })

  test("does not go cold while the API is down, and both people still come back", async () => {
    const pair = await writing(stage, "stuck")
    await stage.chaos.provoke({ do: "api", route: "sync", how: "status" })
    const { conversation } = pair.chat
    conversation.post({ text: "midway" })
    // Cooling cuts the connections: a message still on its way would not count as undelivered.
    await until(() => !conversation.get().outgoing.length, "the room has it")
    const asked = stage.chaos.provoke({ do: "cool", room: "stuck" })
    await expect(asked).rejects.toThrow(
      /did not cool down: \d+ (entry is|entries are) not delivered/,
    )
    await stage.chaos.provoke({ do: "clear" })
    const areIn = () => pair.ana.phase === "live" && pair.bia.phase === "live"
    await until(areIn, "both are back")
    await until(() => app.kept("stuck").length === 2, "the delivery", 20_000)
  })

  test("does not hibernate in the middle of a delivery: it sleeps when that ends", async () => {
    const pair = await writing(stage, "busy")
    // The app sees a delivery and not whose it is: from here on, only this room has one to make.
    await until(async () => {
      const all = ROOMS.map((room) => isCalm(stage, room))
      return (await Promise.all(all)).every(Boolean)
    }, "every room delivers")
    const { bootedAt } = await stage.info("busy")
    const letGo = app.hold()
    onTestFinished(letGo)
    const before = app.seen.length
    pair.chat.conversation.post({ text: "slowly" })
    await until(() => app.seen.length > before, "the delivery starts")
    const asked = { do: "hibernate", room: "busy" }
    expect((await stage.chaos.provoke(asked)).said).toContain(
      "hibernates when it ends",
    )
    letGo()
    await until(() => app.kept("busy").length === 2, "it ends")
    await until(
      async () => (await stage.info("busy")).bootedAt > bootedAt,
      "the room sleeps",
    )
    expect(pair.phases).toEqual(["live"])
  })
})
