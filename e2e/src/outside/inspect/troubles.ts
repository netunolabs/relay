import { setTimeout as sleep } from "node:timers/promises"
import { until } from "../../browser/screen.ts"
import { expect, same } from "../../steps.ts"
import type { Desk } from "./desk.ts"
import { ROOM, sqlOfTheAsleep } from "./panels.ts"
import type { Story } from "./story.ts"

export interface Scene {
  desk: Desk
  story: Story
}

/** Presses the button, and checks what it did and that the room recovered. */
type Proof = (scene: Scene, button: string) => Promise<unknown>

/** How often the room delivers the doc. */
const SYNC_MS = 2_000

const said = (text: string, want: RegExp) =>
  expect(want.test(text), `the screen said "${text}", not ${want}`)

async function timeOf(work: () => Promise<unknown>): Promise<number> {
  const began = performance.now()
  await work()
  return performance.now() - began
}

/** The room sleeps and nobody drops. Reading the disk does not wake it, and one character does. */
const sleeps =
  (card: string, want: RegExp, last: string, word: string): Proof =>
  async ({ desk, story }, button) => {
    const before = await desk.lines(ROOM)
    await story.tells(last)
    said(await desk.provokes(card, button), want)
    await desk.finds(ROOM, "asleep")
    await sqlOfTheAsleep(desk, story.messages)
    await story.tells(word)
    await desk.finds(ROOM, "hot")
    same(await desk.lines(ROOM), before, "the connections that must not drop")
  }

/** Everyone drops, and comes back alone with what they wrote meanwhile. */
const falls =
  (card: string, want: RegExp, word: string): Proof =>
  async ({ desk, story }, button) => {
    const before = await desk.lines(ROOM)
    const pressed = desk.provokes(card, button)
    await story.writes(story.one, word)
    said(await pressed, want)
    await until(async () => {
      const now = await desk.lines(ROOM)
      return now.length === 2 && !now.some((line) => before.includes(line))
    }, "both tabs back on another connection")
  }

const cutsOne: Proof = async ({ desk, story }, button) => {
  const { one, two } = story
  const before = await desk.lines(ROOM)
  await desk.picks("For how long", "for 30 s", desk.card("Cut"))
  said(await desk.provokes("Cut", button), /1 connection cut, and nobody/)
  await one.isOffline()
  await story.writes(one, "no-network")
  await story.writes(two, "with-network")
  // Each try to come back shows for a moment, and drops.
  await until(
    async () => (await desk.lines(ROOM)).length === 1,
    "a single tab left in the room",
  )
  await desk.undoesAll()
  await two.reads("no-network")
  const after = await desk.lines(ROOM)
  same(after.filter((line) => before.includes(line)).length, 1, "who stayed")
}

const freezes: Proof = async ({ desk, story }, button) => {
  const { one, two } = story
  const before = await desk.lines(ROOM)
  said(await desk.provokes("Freeze", button), /nothing gets through, for 30 s/)
  await desk.sees("frozen")
  await story.writes(one, "from-the-ice")
  await story.writes(two, "from-outside")
  await sleep(1_000)
  const [hers, his] = await Promise.all([one.text(), two.text()])
  expect(
    !hers.includes("from-outside") && !his.includes("from-the-ice"),
    "something got through",
  )
  await desk.shot("frozen")
  await desk.undoesAll()
  await two.reads("from-the-ice")
  same(await desk.lines(ROOM), before, "the connections from before the ice")
}

/** With 1 s ± 333 ms, both trips, tab to room and room to the other tab, take 1,334 ms or more. */
const TRIPS_MS = 1_300

const delays: Proof = async ({ desk, story }, button) => {
  await desk.picks("How much", "1 s", desk.card("Latency"))
  said(await desk.provokes("Latency", button), /1 s of delay in each direction/)
  await desk.sees("+1000 ms ± 333")
  const far = await timeOf(() => story.tells("from-afar"))
  expect(far > TRIPS_MS, `with the latency, it arrived in ${far} ms`)
  await desk.opens(ROOM, "Frames")
  await desk.shot("frames-and-faults")
  await desk.undoesAll()
  const near = await timeOf(() => story.tells("up-close"))
  expect(near < TRIPS_MS, `without the latency, it still took ${near} ms`)
}

/** In `embedded`, only the question to the agent leaves the room. It retries twice, and gives up. */
const breaksTheAgent: Proof = async ({ desk, story }, button) => {
  const { one } = story
  const card = desk.card("API")
  await desk.picks("For how long", "until cleared", card)
  said(await desk.provokes("API", button), /answers 503/)
  await story.asks(one, "hear me?")
  await one.canAskAgain()
  await desk.undoesAll()
  await one.asksAgain()
  await story.isAnswered(one)

  await desk.picks("What happens", "is slow", card)
  said(await desk.provokes("API", button), /takes 3 s/)
  const slow = await timeOf(async () => {
    await story.asks(one, "no rush?")
    await story.isAnswered(one)
  })
  expect(slow > 3_000, `the one that should take 3 s took ${slow} ms`)
  await desk.undoesAll()

  await desk.opens(ROOM, "Calls")
  await desk.presses("Failed only")
  await until(
    async () => (await desk.rows("Calls").count()) === 3,
    "the three attempts of the call that failed",
  )
  await desk.rows("Calls").first().click()
  await desk.sees(/503[\s\S]+hear me\?/, desk.detail)
  await desk.shot("failed")
  await desk.presses("Clear the filters")
}

/** How many times something was measured. */
async function timesOf(desk: Desk, name: string): Promise<number> {
  await desk.goes("Metrics")
  return Number((await desk.metric(name))[0] ?? 0)
}

/**
 * Changes the alarm that would save a word. The room leaves memory with it unsaved, the
 * tabs bring it back, and the delivery goes out by itself.
 */
const outlives =
  (word: string): Proof =>
  async ({ desk, story }, button) => {
    await sleep(SYNC_MS)
    const before = await timesOf(desk, "sync")
    await story.tells(word)
    const text = await desk.provokes("Alarm", button)
    said(text, /It is due in ([12](\.\d)? s|\d+ ms)/)
    await desk.isOver()
    await until(
      async () => (await timesOf(desk, "sync")) > before,
      "the delivery",
    )
    await desk.opens(ROOM, "Frames")
    const back = new RegExp(`what the room does not have: writes "${word}"`)
    await desk.sees(back, desk.rows("Frames"))
  }

const hurriesTheAlarm: Proof = async ({ desk }, button) => {
  await sleep(SYNC_MS)
  const before = await timesOf(desk, "gauge")
  said(await desk.provokes("Alarm", button), /fired now, .+ early/)
  await until(async () => (await timesOf(desk, "gauge")) > before, "the round")
}

/** The proof of each button of the faults, in the order they run. */
export const PROOFS: Record<string, Proof> = {
  Hibernate: sleeps(
    "Hibernate",
    /example hibernated/,
    "good-night",
    "good-morning",
  ),
  "Hibernate every room": sleeps(
    "Regular deploy",
    /1 room hib/,
    "old-code",
    "new-code",
  ),
  Delay: delays,
  Provoke: breaksTheAgent,
  Lose: outlives("no-alarm"),
  "Delay 30 s": outlives("late-alarm"),
  "Fire now": hurriesTheAlarm,
  "Cut every tab": falls("Cut", /2 connections cut/, "mid-cut"),
  "Cut the tab": cutsOne,
  Freeze: freezes,
  "Crash the room": falls("Crash the room", /example crashed/, "mid-crash"),
  "Cool the room down": falls("Cool down", /forgot its copy/, "mid-chill"),
  "Restart the relay": falls(
    "Immediate deploy",
    /the relay restarted/,
    "mid-restart",
  ),
}

/** The ones that aim at a single tab. */
const AT_ONE = new Set(["Cut the tab", "Freeze"])

/** A new button on the screen needs a new proof here. */
export async function provesThemAll({ desk, story }: Scene) {
  await desk.lines(ROOM)
  await desk.openChaos()
  const all = await desk.acts()
  await desk.shot("faults")
  await desk.aims(new RegExp(`^${await story.one.name()}`))
  const both = new Set([...all, ...(await desk.acts())])
  same([...both].sort(), Object.keys(PROOFS).sort(), "the buttons with a proof")
}

/** The ones proven with the metrics in view. */
const BY_METRICS = new Set(["Lose", "Delay 30 s", "Fire now"])

/** Points the fault where the button asks. */
export async function aim({ desk, story }: Scene, button: string) {
  await desk.openChaos()
  if (BY_METRICS.has(button)) {
    await desk.goes("Metrics")
    return desk.aimsAt(ROOM)
  }
  await desk.lines(ROOM)
  const tab = AT_ONE.has(button) && new RegExp(`^${await story.one.name()}`)
  return desk.aims(tab || undefined)
}
