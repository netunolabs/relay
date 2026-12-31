import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { openStage, type Stage } from "./stage.ts"
import { phasesOf, type Tab, until } from "./tab.ts"

/** Each failed try draws a longer wait, of up to 10 s: with no network for 2 s, that is up to 12. */
const BACK_MS = 15_000
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe("the network of a tab", { timeout: 30_000 }, () => {
  let stage: Stage
  beforeAll(async () => {
    stage = await openStage()
  }, 60_000)
  afterAll(() => stage.stop())
  afterEach(() => stage.chaos.provoke({ do: "clear" }))

  const provoke = (ask: Record<string, unknown>) => stage.chaos.provoke(ask)
  const lineOf = (room: string, person: string) =>
    stage.lines.all.find((one) => one.room === room && one.person === person)
  const chats = (some: Tab[]) => Promise.all(some.map((tab) => tab.chat()))

  test("cut, only that tab drops, and it comes back with what was said meanwhile", async () => {
    const [ana, bia] = await stage.pair("cut-one")
    const [mine, hers] = await chats([ana, bia])
    const before = lineOf("cut-one", "user:ana")?.id
    const phases = phasesOf(ana)
    const { said, faults } = await provoke({
      ...{ do: "cut", room: "cut-one", person: "ana" },
    })
    expect([said, faults]).toEqual(["1 connection cut", []])
    hers?.conversation.post({ text: "without you" })
    await until(() => phases.includes("offline"), "ana drops")
    mine?.conversation.post({ text: "no network" })
    expect(bia.phase).toBe("live")
    await until(() => mine?.said.length === 2, "ana has both")
    await until(() => hers?.said.length === 2, "bia has both")
    expect(hers?.said.toSorted()).toEqual(["no network", "without you"])
    expect(lineOf("cut-one", "user:ana")?.id).not.toBe(before)
  })

  test("cut with a time limit, it does not come back before the limit", async () => {
    const [ana, bia] = await stage.pair("no-network")
    await until(() => bia.others.length, "bia sees ana")
    const phases = phasesOf(ana)
    let isAlone = false
    bia.room.subscribe(() => {
      isAlone ||= !bia.others.length
    })
    const began = Date.now()
    const target = { room: "no-network", person: "user:ana" }
    const { faults } = await provoke({ do: "cut", ...target, for: 2_000 })
    expect(faults).toMatchObject([{ do: "cut", room: "no-network" }])
    await until(() => phases.includes("offline"), "ana drops")
    await until(() => isAlone, "bia notices")
    await until(() => ana.phase === "live", "ana comes back", BACK_MS)
    expect(Date.now() - began).toBeGreaterThan(1_900)
    expect(stage.chaos.faults()).toEqual([])
    await until(() => bia.others.length, "bia sees ana again")
  })

  test("cut by the name of the connection, it does not come back through another one either", async () => {
    const [ana, bia] = await stage.pair("another-one")
    const phases = phasesOf(ana)
    const line = lineOf("another-one", "user:ana")?.id
    const began = Date.now()
    const { said, faults } = await provoke({ do: "cut", line, for: 2_000 })
    expect(said).toBe("1 connection cut, and nobody comes back for 2 s")
    expect(faults).toMatchObject([
      { do: "cut", about: "user:ana in another-one: no network" },
    ])
    await until(() => phases.includes("offline"), "ana drops")
    await until(() => ana.phase === "live", "ana comes back", BACK_MS)
    expect(Date.now() - began).toBeGreaterThan(1_900)
    expect(bia.phase).toBe("live")
  })

  test("frozen, nothing gets through in either direction, and then everything arrives in order", async () => {
    const [ana, bia] = await stage.pair("ice")
    const [mine, hers] = await chats([ana, bia])
    const line = lineOf("ice", "user:ana")
    const { faults } = await provoke({ do: "freeze", line: line?.id })
    expect(faults).toMatchObject([
      { do: "freeze", line: line?.id, until: null },
    ])
    expect(line?.isFrozen).toBe(true)
    for (const text of ["1", "2", "3"]) hers?.conversation.post({ text })
    mine?.conversation.post({ text: "from ana" })
    await until(() => hers?.said.length === 3, "bia talks alone")
    await wait(500)
    expect(hers?.said).toEqual(["1", "2", "3"])
    expect(mine?.said.filter((text) => text !== "from ana")).toEqual([])
    expect([ana.phase, bia.others]).toEqual(["live", ["ana"]])

    await provoke({ do: "clear", fault: faults[0]?.id })
    await until(() => hers?.said.length === 4, "bia hears ana")
    await until(() => mine?.said.length === 4, "ana hears all of them")
    expect(mine?.said).toEqual(["1", "2", "3", "from ana"])
    expect(lineOf("ice", "user:ana")).toBe(line)
  })

  test("the fault of a connection ends with that connection", async () => {
    await stage.pair("end")
    const line = lineOf("end", "user:ana")
    await provoke({ do: "latency", line: line?.id, ms: 50 })
    line?.cut()
    await until(() => stage.chaos.faults().length === 0, "the fault ends")
  })

  test("with latency, each message takes longer, and arrives in order", async () => {
    const [ana, bia] = await stage.pair("far")
    const [mine, hers] = await chats([ana, bia])
    await provoke({ do: "latency", person: "ana", ms: 2_000, jitter: 500 })
    let heard = 0
    mine?.conversation.subscribe(() => {
      if (mine.said.length) heard ||= Date.now()
    })
    const began = Date.now()
    const texts = Array.from({ length: 20 }, (_, i) => `${i}`)
    const [first = "", ...others] = texts
    hers?.conversation.post({ text: first })
    await until(() => hers?.said.length, "bia sees their own")
    for (const text of others) hers?.conversation.post({ text })
    await until(() => mine?.said.length === 20, "ana sees all of them")
    expect(heard - began).toBeGreaterThan(1_450)
    expect(mine?.said).toEqual(texts)

    await provoke({ do: "clear" })
    expect(lineOf("far", "user:ana")?.delay).toBeNull()
    hers?.conversation.post({ text: "near" })
    await until(() => mine?.said.includes("near"), "ana sees this one at once")
  })

  test("latency without a target also applies to whoever enters later", async () => {
    const { said } = await provoke({ do: "latency", person: "eva", ms: 10 })
    expect(said).toContain("it applies to whoever enters")
    await provoke({ do: "clear" })
    await provoke({ do: "latency", ms: 150 })
    await stage.pair("later")
    expect(lineOf("later", "user:bia")?.delay).toEqual({ ms: 150, jitter: 0 })
  })

  test("a target that does not exist is an error, not a fault that does nothing", async () => {
    await stage.pair("target")
    const line = provoke({ do: "freeze", line: "c999" })
    await expect(line).rejects.toThrow(/c999 is not open.+\(user:ana\)/)
    const room = provoke({ do: "latency", room: "mistake", ms: 10 })
    await expect(room).rejects.toThrow('there is no room "mistake"')
    const person = provoke({ do: "cut", room: "target", person: "eva" })
    await expect(person).rejects.toThrow("there is no open connection")
    expect(stage.chaos.faults()).toEqual([])
  })
})
