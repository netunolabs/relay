import { join } from "node:path"
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"
import { RoomAlarm } from "../src/chaos/alarm.ts"
import type { Engine, Slept } from "../src/local/engine.ts"
import { openStage, type Stage } from "./stage.ts"
import { type Tab, type Text, until } from "./tab.ts"
import { temporary } from "./temporary.ts"

const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
const SYNC_MS = 2_000
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe("the alarm of a room", { timeout: 40_000 }, () => {
  let stage: Stage
  beforeAll(async () => {
    stage = await openStage()
  }, 60_000)
  afterAll(() => stage.stop())

  const of = (room: string, what: string) =>
    stage.measured.filter((one) => one.room === room && one.of === what)
  const isOver = () => stage.chaos.faults().length === 0

  /** A room with nothing left to deliver: its next alarm comes with its next entry. */
  async function settled(room: string): Promise<[Tab, Text, Text]> {
    const [ana, bia] = await stage.pair(room)
    const [mine, hers] = await Promise.all([ana.text(), bia.text()])
    await until(() => of(room, "sync").length, "the first delivery")
    return [ana, mine, hers]
  }

  /** A room that waits for the answer of an agent: it does not sleep before that. */
  async function busy(room: string) {
    const [ana] = await settled(room)
    const chat = await ana.chat()
    const slow = { do: "api", route: "turn", how: "slow", ms: 15_000, times: 1 }
    await stage.chaos.provoke(slow)
    chat.conversation.post({ text: "think hard", to: ["agent:echo"] })
    await until(isOver, "the room calls the agent")
  }

  test("when it is lost, nothing is delivered until someone talks to the room", async () => {
    const room = "lost"
    const [ana, mine, hers] = await settled(room)
    const before = of(room, "sync").length
    mine.write("hi")
    await until(() => hers.read().includes("hi"), "bia reads it")
    const { said } = await stage.chaos.provoke({
      ...{ do: "alarm", room, how: "lose" },
    })
    expect(said).toMatch(/the next alarm of lost does not fire.+due in/)
    await until(isOver, "the alarm is lost")
    await wait(SYNC_MS)
    expect(of(room, "sync")).toHaveLength(before)

    ana.room.share({ at: "doc" })
    await until(() => of(room, "sync").length > before, "the delivery")
    expect(of(room, "alarm-late")).toHaveLength(1)
    expect((await stage.info(room)).blocks.doc?.pending).toBe(0)
    expect([ana.phase, hers.read()]).toEqual(["live", mine.read()])
  })

  test("when it is lost with characters still in memory, the tabs bring them back", async () => {
    const room = "remembered"
    const [ana, mine, hers] = await settled(room)
    // The first edit of each tab is saved at once. The others wait in memory.
    mine.write("hi")
    const pending = async () => (await stage.info(room)).blocks.doc?.pending
    await until(
      async () => (await pending()) === 0,
      "the first edit is delivered",
    )
    const before = of(room, "sync").length
    mine.write("bye")
    await until(() => hers.read().includes("bye"), "bia reads it")
    await stage.chaos.provoke({ do: "alarm", room, how: "lose" })
    await until(isOver, "the alarm is lost")
    expect(of(room, "sync")).toHaveLength(before)

    await until(() => of(room, "sync").length > before, "the delivery")
    expect(of(room, "alarm-late")).toEqual([])
    expect([await pending(), ana.phase]).toEqual([0, "live"])
    expect(hers.read()).toEqual(mine.read())
    expect(mine.read()).toContain("bye")
  })

  test("when it is late, the delivery goes out by itself after its time", async () => {
    const room = "late"
    const [ana, mine] = await settled(room)
    const before = of(room, "sync").length
    mine.write("hi")
    const lateMs = 2_500
    await stage.chaos.provoke({ do: "alarm", room, how: "delay", ms: lateMs })
    const [last] = await until(() => {
      const some = of(room, "sync").slice(before)
      return some.length ? some : null
    }, "the delivery")
    expect(last?.age).toBeGreaterThan(SYNC_MS + lateMs - 200)
    expect(of(room, "alarm-late")).toEqual([])
    expect(isOver()).toBe(true)
    expect(ana.phase).toBe("live")
  })

  test("when it is hurried, the sweep due in a minute happens now", async () => {
    const room = "hurried"
    await settled(room)
    const before = of(room, "gauge").length
    const asked = { do: "alarm", room, how: "hurry" }
    const { said, faults } = await stage.chaos.provoke(asked)
    expect(said).toMatch(/fired now, \d+(\.\d)? s early/)
    expect(faults).toEqual([])
    await until(() => of(room, "gauge").length > before, "the sweep", 2_000)
  })

  test("when the fault is cleared in time, it fires as usual", async () => {
    const room = "cleared"
    const [, mine] = await settled(room)
    const before = of(room, "sync").length
    mine.write("hi")
    await stage.chaos.provoke({ do: "alarm", room, how: "lose" })
    await stage.chaos.provoke({ do: "clear" })
    await until(() => of(room, "sync").length > before, "the delivery", 4_000)
    expect(of(room, "alarm-late")).toEqual([])
  })

  test("a fault cut off midway puts back the time it changed", async () => {
    const room = "cut-off"
    const [, mine] = await settled(room)
    const before = of(room, "sync").length
    const { engine } = stage
    const alarm = new RoomAlarm(
      engine,
      await engine.idOf("Room", room),
      (work) => work(),
    )
    const sleep = engine.hibernate.bind(engine)
    vi.spyOn(engine, "hibernate")
      .mockImplementationOnce(sleep)
      .mockRejectedValueOnce(new Error("the relay closed"))
    onTestFinished(() => void vi.restoreAllMocks())
    mine.write("hi")
    const skipped = alarm.skip(null, new AbortController().signal)
    await expect(skipped).rejects.toThrow("the relay closed")
    await until(() => of(room, "sync").length > before, "the delivery", 4_000)
    expect(of(room, "alarm-late")).toEqual([])
  })

  test("with a time limit and people who write without a pause, nothing is lost", async () => {
    const room = "crowded"
    const [ana, mine, hers] = await settled(room)
    const { said } = await stage.chaos.provoke({
      ...{ do: "alarm", room, how: "lose", for: 5_000 },
    })
    expect(said).toContain("every alarm of crowded")
    const words = Array.from({ length: 100 }, (_, i) => ` ${i}`)
    for (const word of words) {
      mine.write(word)
      await wait(50)
    }
    await until(isOver, "the time limit ends")
    mine.write(" end")
    await until(() => hers.read().includes("end"), "bia reads it all")
    const pending = async () => (await stage.info(room)).blocks.doc?.pending
    await until(async () => (await pending()) === 0, "everything is delivered")
    expect(hers.read()).toContain(words.join(""))
    expect([ana.phase, stage.said]).toEqual(["live", []])
  })

  test("in a busy room, does not claim to have hurried it", async () => {
    const room = "busy"
    await busy(room)
    const isKept = () => of(room, "sync").some((one) => one.block !== "doc")
    await until(isKept, "only the sweep due in a minute is left")
    const asked = stage.chaos.provoke({ do: "alarm", room, how: "hurry" })
    await expect(asked).rejects.toThrow("the alarm keeps its time")
  })

  test("the fault survives a restart of the relay midway", async () => {
    const room = "restart"
    const complained = vi.spyOn(console, "error")
    const slept = vi.spyOn(stage.engine, "hibernate")
    onTestFinished(() => void vi.restoreAllMocks())
    await busy(room)
    await stage.chaos.provoke({
      ...{ do: "alarm", room, how: "lose", for: 60_000 },
    })
    await until(
      () => slept.mock.calls.length,
      "the fault waits for the room to sleep",
    )
    await stage.chaos.provoke({ do: "deploy", immediate: true })
    await wait(300)
    expect(stage.chaos.faults()).toMatchObject([{ do: "alarm", room }])
    expect(complained).not.toHaveBeenCalled()
    await stage.chaos.provoke({ do: "clear" })
  })

  test("there is nothing to lose in a room that expects nothing", async () => {
    const room = "empty"
    const [ana, bia] = await stage.pair(room)
    ana.leave()
    bia.leave()
    await stage.chaos.provoke({ do: "cool", room })
    const asked = stage.chaos.provoke({ do: "alarm", room, how: "lose" })
    await expect(asked).rejects.toThrow("has no alarm scheduled")
  })
})

/** The alarm of a room that is only a file, with nobody to fire it. */
function alarmIn(ms: number, hibernate: Engine["hibernate"]) {
  const file = join(temporary(), "room.sqlite")
  const db = new DatabaseSync(file)
  onTestFinished(() => db.close())
  db.exec("CREATE TABLE _cf_METADATA (key INTEGER PRIMARY KEY, value)")
  const at = Date.now() + ms
  const change = db.prepare("INSERT INTO _cf_METADATA VALUES (1, ?)")
  change.run(BigInt(at) * 1_000_000n)
  const engine = { hibernate, fileOf: () => file } as unknown as Engine
  return { alarm: new RoomAlarm(engine, "room", (work) => work()), at }
}

test.for<[when: string, before: Slept[]]>([
  ["before the change", []],
  ["in the middle of it", ["done"]],
])(
  "a room that is busy %s keeps its alarm, and the fault waits for the next one",
  async ([, before]) => {
    const hibernate = vi.fn(async () => before.shift() ?? "busy")
    const { alarm, at } = alarmIn(130, hibernate)
    expect(await alarm.skip(null, AbortSignal.timeout(300))).toBeNull()
    expect(alarm.at).toBe(at)
    // The 80 ms until it is too close, checked every 20 ms.
    expect(hibernate.mock.calls.length).toBeLessThan(7)
  },
)

test("a room that takes too long to sleep keeps its alarm: it could fire during the change", async () => {
  const { alarm, at } = alarmIn(200, async () => {
    await wait(at - 30 - Date.now())
    return "done"
  })
  expect(await alarm.skip(null, AbortSignal.timeout(400))).toBeNull()
  expect(alarm.at).toBe(at)
})

test("the change never waits for the disk with the file of the room locked", async () => {
  const { alarm } = alarmIn(60_000, async () => "done")
  const waits: unknown[] = []
  const { close } = DatabaseSync.prototype
  vi.spyOn(DatabaseSync.prototype, "close").mockImplementation(function (
    this: InstanceType<typeof DatabaseSync>,
  ) {
    const of = (query: string) => Object.values(this.prepare(query).get() ?? {})
    const [changed] = of("SELECT total_changes()")
    if (changed) waits.push(...of("PRAGMA synchronous"))
    close.call(this)
  })
  onTestFinished(() => void vi.restoreAllMocks())
  expect(await alarm.hurry()).toBe("done")
  expect(waits.map(Number)).toEqual([0])
})

test("a fault that is on prints no error when the relay closes", async () => {
  const complained = vi.spyOn(console, "error")
  onTestFinished(() => void vi.restoreAllMocks())
  const stage = await openStage()
  await stage.pair("room")
  const asked = { do: "alarm", room: "room", how: "lose", for: 60_000 }
  await stage.chaos.provoke(asked)
  await stage.stop()
  await wait(200)
  expect(complained).not.toHaveBeenCalled()
}, 40_000)
