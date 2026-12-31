import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Vault } from "../src/vault.ts"
import {
  breakBoth,
  breakCopies,
  breakUnmerged,
  copiesOf,
  copyName,
  type Fault,
  onDisk,
  unmergedName,
} from "./broken-disk.ts"
import { FakeRoom, FIELD } from "./doc-room.ts"
import { pass, setUp, Tab, tearDown, typing, until } from "./doc-tab.ts"

const TITLE = "title"
/** Longer than every time limit of the database, and than the retries of unmerged text. */
const LONG = 20_000

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(tearDown)

const open = (person: string) => Tab.open(room, person)

/** The databases of this browser in someone's name. */
async function banksOf(person: string): Promise<string[]> {
  const prefix = `${new Vault(`user:${person}`).name()}:`
  const all = await indexedDB.databases()
  return all.flatMap(({ name = "" }) => (name.startsWith(prefix) ? name : []))
}

/** Signs out, and tells what the screen showed from then on. */
async function signOut(tab: Tab) {
  const from = tab.views.length
  const issues = tab.issues.length
  let isDone = false
  void tab.client.signOut().then(() => {
    isDone = true
  })
  await until(() => isDone, "sign out")
  return () => ({
    texts: tab.views.slice(from).filter(({ doc }) => doc !== null),
    unmerged: tab.views.slice(from).flatMap(({ unmerged }) => unmerged),
    told: tab.issues.slice(issues).map(({ source }) => source),
  })
}

const NOTHING_SHOWN = { texts: [], unmerged: [], told: ["room"] }

function expectOut(tab: Tab) {
  expect(tab.phase).toBe("closed:signed_out")
  expect(tab.view).toMatchObject({ doc: null, provider: null, unmerged: [] })
  expect(tab.edit(typing("late"))).toBe(false)
}

/** Leaves unmerged text, and text the room does not have yet. */
async function leaveWork(tab: Tab) {
  room.refuse = () => "full"
  tab.type("refused")
  await tab.offers("refused")
  room.refuse = null
  await tab.enters()
  tab.goOffline()
  tab.type("to send")
  await tab.stores()
}

test("signing out closes the doc and deletes the copy and the unmerged text, and only the person's own", async () => {
  const other = new FakeRoom("wiki:acme:2")
  const [ana, there] = [await open("ana"), await Tab.open(other, "ana")]
  there.type("in another room")
  await there.saves()
  const bruno = await open("bruno")
  await leaveWork(bruno)
  await leaveWork(ana)
  expect(await banksOf("ana")).toHaveLength(3)
  const shown = await signOut(ana)
  await pass(LONG)
  expectOut(ana)
  expectOut(there)
  expect(shown()).toEqual(NOTHING_SHOWN)
  expect(await banksOf("ana")).toEqual([])
  expect(await copiesOf(other)).toEqual([])

  expect((await banksOf("bruno")).sort()).toEqual(
    [copyName(room, "bruno"), unmergedName("bruno")].sort(),
  )
  expect(bruno.unmerged).toEqual(["refused"])
  bruno.goOnline()
  await bruno.enters()
  await bruno.saves()
  expect(room.text).toBe("to send")
})

test("signing out in one tab closes the doc in all of them, and none keeps it again", async () => {
  const tabs = [await open("ana"), await open("ana"), await open("ana")]
  const [first, second, third] = tabs as [Tab, Tab, Tab]
  await leaveWork(second)
  third.goOffline()
  third.type("another to send")
  await third.stores()
  await signOut(first)
  await pass(LONG)
  for (const tab of tabs) expectOut(tab)
  expect(await banksOf("ana")).toEqual([])
})

test("the same person, signing in again, starts from what the room has", async () => {
  const ana = await open("ana")
  ana.type("saved")
  await ana.saves()
  await leaveWork(ana)
  await signOut(ana)
  await pass(LONG)
  const again = await open("ana")
  await pass(500)
  expect(again.text).toBe("saved")
  expect(again.view).toMatchObject({ unmerged: [], hasCopy: true })
  again.type(" and more")
  await again.saves()
  await pass(500)
  expect(await copiesOf(room)).toEqual([copyName(room, "ana")])
  expectOut(ana)
})

const disks = {
  copies: (fault: Fault) => breakCopies(room, fault),
  "unmerged text": (fault: Fault) => breakUnmerged(fault),
  everything: (fault: Fault) => breakBoth(fault),
} as const

test.each(
  (Object.keys(disks) as (keyof typeof disks)[]).flatMap((which) =>
    (["late", "silent"] as const).map((fault) => [which, fault] as const),
  ),
)(
  "with a save in the middle, nothing comes back (%s, %s)",
  async (which, fault) => {
    const [ana, other] = [await open("ana"), await open("ana")]
    await pass(300)
    const disk = disks[which](fault)
    room.refuse = () => "full"
    ana.type("refused")
    other.goOffline()
    other.type("to send")
    await until(() => ana.unmerged.length > 0, "offer")
    const shown = await signOut(ana)
    await pass(LONG)
    disk.restart()
    disk.stop()
    await pass(LONG)
    expectOut(ana)
    expectOut(other)
    expect(shown()).toEqual(NOTHING_SHOWN)
    expect(await banksOf("ana")).toEqual([])
  },
)

test("what the unmerged text database answers late does not come back to memory", async () => {
  const ana = await open("ana")
  await leaveWork(ana)
  ana.goOnline()
  await ana.enters()
  await ana.saves()
  await pass(300)
  const disk = breakUnmerged("late")
  room.refuse = () => "full"
  ana.type("other")
  await ana.offers("refused", "other")
  const { leftovers } = ana
  await signOut(ana)
  for (let ms = 0; ms < LONG; ms += 250) {
    await pass(250)
    expect([leftovers.list, leftovers.loose]).toEqual([[], []])
  }
  disk.stop()
})

test("a copy about to be created again does not open another database after the sign-out", async () => {
  vi.stubGlobal("BroadcastChannel", undefined)
  const ana = await open("ana")
  ana.type("one")
  await ana.saves()
  await pass(300)
  // Another tab already started another copy in place of this one.
  await onDisk(room, "ana", (_, facts) => facts.put("other", "life"))
  const disk = breakCopies(room, "late", { lateMs: 100 })
  ana.type(" two")
  await pass(50)
  const opening = vi.spyOn(indexedDB, "open")
  new Vault("user:ana").seal()
  await pass(LONG)
  disk.stop()
  expect(opening).not.toHaveBeenCalled()
})

test("unmerged text that was waiting for another try does not come back", async () => {
  const disk = breakUnmerged("abort")
  const ana = await open("ana")
  room.refuse = () => "full"
  ana.type("refused")
  await ana.offers("refused")
  await ana.enters()
  disk.stop()
  const shown = await signOut(ana)
  await pass(LONG)
  expectOut(ana)
  expect(shown()).toEqual(NOTHING_SHOWN)
  expect(await banksOf("ana")).toEqual([])
})

test("with no channel between tabs, whoever loses the database does not rebuild it", async () => {
  vi.stubGlobal("BroadcastChannel", undefined)
  const [ana, other] = [await open("ana"), await open("ana")]
  await leaveWork(other)
  await signOut(ana)
  await pass(LONG)
  expect(await banksOf("ana")).toEqual([])
  // It does not know yet, but nothing it does reaches the browser.
  if (other.isEditable) other.type(" late")
  await pass(LONG)
  expect(await banksOf("ana")).toEqual([])
})

test("whatever the moment of the sign-out, nothing stays or shows up again", async () => {
  for (let at = 0; at <= 160; at += 5) {
    const person = `ana${at}`
    const before = await open(person)
    await leaveWork(before)
    before.close()
    await pass(50)

    room.refuse = () => "full"
    const tab = new Tab(room, person)
    await pass(at)
    if (tab.isEditable) tab.type("more")
    await pass(at % 25)
    const shown = await signOut(tab)
    await pass(9_000)
    room.refuse = null
    expect({ at, ...shown() }).toEqual({ at, ...NOTHING_SHOWN })
    expectOut(tab)
    expect(await banksOf(person)).toEqual([])
  }
}, 60_000)

// One answers within the time limit of whoever opens the doc, and the other only later.
test.each([1_000, 4_000])(
  "a database that takes %i ms to open does not bring the doc back",
  async (lateMs) => {
    const before = await open("ana")
    await leaveWork(before)
    before.close()
    await pass(50)
    const disk = breakBoth("late", { lateMs })
    const tab = new Tab(room, "ana")
    await pass(500)
    expect(tab.view.doc).toBeNull()
    const shown = await signOut(tab)
    await pass(LONG)
    disk.stop()
    await pass(LONG)
    expectOut(tab)
    expect(shown()).toEqual(NOTHING_SHOWN)
    expect(await banksOf("ana")).toEqual([])
  },
)

test("whoever had already lost their sign-in also leaves a clean screen when signing out", async () => {
  const ana = await open("ana")
  await leaveWork(ana)
  room.access.set("user:ana", "unauthenticated")
  ana.goOnline()
  await until(() => ana.phase === "closed:unauthenticated", "stop")
  await pass(300)
  // Stopped, it still shows the doc, for whoever signs in again.
  expect(ana.text).toBe("to send")
  expect(ana.unmerged).toEqual(["refused"])
  await signOut(ana)
  await pass(LONG)
  expectOut(ana)
  expect(await banksOf("ana")).toEqual([])
})

test("closing the doc and signing out right after leaves nothing either", async () => {
  const ana = await open("ana")
  await leaveWork(ana)
  const disk = breakBoth("late", { lateMs: 500 })
  ana.type(" still going")
  ana.handle.close()
  await signOut(ana)
  await pass(LONG)
  disk.stop()
  await pass(LONG)
  expect(ana.view).toMatchObject({ doc: null, unmerged: [] })
  expect(await banksOf("ana")).toEqual([])
})

test("trying again after a sign-out opens nothing and creates no database", async () => {
  const ana = await Tab.open(room, "ana", { fields: [FIELD, TITLE] })
  ana.type("one")
  await ana.saves()
  await signOut(ana)
  const { asked } = ana
  ana.client.retry()
  await pass(LONG)
  expect(ana.asked).toBe(asked)
  expectOut(ana)
  expect(await banksOf("ana")).toEqual([])
})
