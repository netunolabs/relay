import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type * as Y from "yjs"
import type { SaveStatus } from "../src/index.ts"
import {
  breakBoth,
  breakCopies,
  breakUnmerged,
  copyName,
  onDisk,
  onlyTheFirst,
  unmergedName,
} from "./broken-disk.ts"
import { FakeRoom } from "./doc-room.ts"
import {
  adding,
  answerSlowly,
  block,
  bodyOf,
  erasing,
  pass,
  replacing,
  setUp,
  Tab,
  type TabOptions,
  tearDown,
  turn,
  typing,
  until,
} from "./doc-tab.ts"

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(tearDown)

const open = (person: string, options?: TabOptions) =>
  Tab.open(room, person, options)

/** Ana and Bruno in the same document, with text the room has. */
async function pair() {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  ana.type("shared ")
  await bruno.sees("shared")
  await ana.saves()
  await pass(300)
  return [ana, bruno] as const
}

/** Bruno replaces the block while Ana's text is still on its way. */
async function overwrite(ana: Tab, bruno: Tab, text: string) {
  bruno.edit(replacing("another title"))
  await pass(5)
  ana.type(text)
  await until(() => ana.unmerged.includes(text), "offer")
}

const discardAll = (tab: Tab) =>
  Promise.all(tab.view.unmerged.map(({ id }) => tab.session.discard(id)))

const saysOf = (tab: Tab, from = 0) =>
  new Set<SaveStatus>(tab.views.slice(from).map((v) => v.save))

test("unmerged text that the database refuses stays in the copy, and comes back after a reload", async () => {
  const [ana, bruno] = await pair()
  const broken = breakUnmerged("abort")
  await overwrite(ana, bruno, "WORDS")
  await ana.saves()
  expect(ana.view.hasCopy).toBe(true)
  ana.type(" and on")
  await ana.saves()
  await pass(1_000)
  ana.crash()
  // The unmerged text database is not back yet: the copy is what keeps it.
  const second = await open("ana")
  await second.offers("WORDS")
  await second.saves()
  await pass(1_000)
  second.crash()
  broken.stop()
  const third = await open("ana")
  await third.offers("WORDS")
  await discardAll(third)
  await pass(300)
  const fourth = await third.reload()
  await fourth.enters()
  await fourth.saves()
  expect(fourth.unmerged).toEqual([])
})

test("a tab that dies with unmerged text on its way to the database does not lose it", async () => {
  const [ana, bruno] = await pair()
  const dead = breakUnmerged("silent")
  await overwrite(ana, bruno, "WORDS")
  await ana.saves()
  ana.crash()
  dead.stop()
  const again = await open("ana")
  await again.offers("WORDS")
})

test("whatever the moment the tab dies, kept text is not lost", async () => {
  answerSlowly()
  let isHeld = false
  for (let turns = 0; !isHeld; turns++) {
    room = new FakeRoom(`wiki:acme:${turns}`)
    const [ana, bruno] = await pair()
    ana.goOffline()
    ana.type("WORDS")
    await ana.stores()
    bruno.edit(replacing("another title"))
    await bruno.saves()
    const dead = breakUnmerged("silent")
    ana.goOnline()
    let dying: Promise<void> | undefined
    const die = async () => {
      for (let i = 0; i < turns; i++) await turn()
      isHeld = ana.sheet.copy.shelters(ana.leftovers.loose)
      ana.crash()
    }
    ana.handle.subscribe(() => {
      if (ana.view.unmerged.length) dying ??= die()
    })
    await until(() => dying, "the room answers")
    await dying
    dead.stop()
    bruno.close()
    const again = await open("ana")
    await again.offers("WORDS")
    again.close()
    await pass(20)
  }
}, 20_000)

test("unmerged text that only the copy has survives a restart the room does not finish", async () => {
  const [ana, bruno] = await pair()
  const broken = breakUnmerged("abort")
  await overwrite(ana, bruno, "WORDS")
  await ana.saves()
  await pass(500)
  room.tellSum("other")
  await until(() => ana.opens === 2, "start over")
  ana.goOffline()
  await pass(500)
  ana.crash()
  broken.stop()
  room.sum = null
  const again = await open("ana")
  await again.offers("WORDS")
})

test("unmerged text that only the copy has comes back with it, if the browser deletes the copy", async () => {
  const [ana, bruno] = await pair()
  const broken = breakUnmerged("abort")
  await overwrite(ana, bruno, "WORDS")
  await ana.saves()
  indexedDB.deleteDatabase(copyName(room, "ana"))
  await pass(100)
  ana.crash()
  broken.stop()
  const again = await open("ana")
  await again.offers("WORDS")
})

test("unmerged text that the copy brought too late is still offered", async () => {
  const [ana, bruno] = await pair()
  const broken = breakUnmerged("abort")
  await overwrite(ana, bruno, "WORDS")
  await ana.saves()
  await pass(300)
  ana.crash()
  broken.stop()
  const slow = breakCopies(room, "late", { strikes: onlyTheFirst("readonly") })
  const again = await open("ana")
  await again.offers("WORDS")
  slow.stop()
})

test("unmerged text discarded on the next visit does not come back from the one before", async () => {
  const [ana, bruno] = await pair()
  const broken = breakUnmerged("abort")
  await overwrite(ana, bruno, "WORDS")
  await ana.saves()
  const again = await ana.reload()
  await again.offers("WORDS")
  broken.stop()
  await discardAll(again)
  await pass(12_000)
  expect(again.unmerged).toEqual([])
})

test("a save that failed does not take the unmerged text off the screen, and is tried again", async () => {
  const [ana, bruno] = await pair()
  const two = await open("ana")
  await two.sees("shared")
  await pass(300)
  const broken = breakUnmerged("abort", { strikes: onlyTheFirst("readwrite") })
  await overwrite(ana, bruno, "WORDS")
  await pass(100)
  expect(two.unmerged).toEqual([])
  // The other tab's unmerged text makes this one read the list again.
  room.refuse = () => "shape"
  two.type("from the second")
  await until(() => two.unmerged.length === 2, "offer both")
  room.refuse = null
  expect(two.unmerged.sort()).toEqual(["WORDS", "from the second"])
  await until(() => ana.unmerged.length === 2, "offer both")
  broken.stop()
  const again = await ana.reload()
  await until(() => again.unmerged.length === 2, "offer both")
})

test("what was already in this browser is not lost as it becomes unmerged text", async () => {
  const [ana, bruno] = await pair()
  const other = await open("ana")
  ana.goOffline()
  ana.type("WORDS")
  await ana.stores()
  ana.crash()
  bruno.edit(replacing("another title"))
  await other.sees("another title")
  await pass(300)
  other.close()
  await pass(50)
  const broken = breakUnmerged("abort")
  const again = await open("ana")
  await again.offers("WORDS")
  await again.saves()
  await pass(1_000)
  again.crash()
  broken.stop()
  const last = await open("ana")
  await last.offers("WORDS")
})

test("without the database and the copy, the screen says the unmerged text is only in this tab", async () => {
  const [ana, bruno] = await pair()
  const broken = breakBoth("abort")
  await overwrite(ana, bruno, "WORDS")
  await until(() => ana.view.save === "unsaved", "warn")
  room.refuse = () => "shape"
  ana.type("refused")
  await ana.offers("WORDS", "refused")
  room.refuse = null
  await until(() => ana.phase === "live", "start over")
  await pass(1_000)
  expect(ana.view.save).toBe("unsaved")
  const [first] = ana.view.unmerged
  await ana.session.discard(first?.id ?? "")
  expect(ana.unmerged).toEqual(["refused"])
  broken.stop()
  // The disk is back: the tab keeps trying, and the warning goes away.
  await until(() => ana.view.save === "saved", "keep", 10_000)
  const again = await ana.reload()
  await again.offers("refused")
})

test("closing with both databases stopped still keeps the text, if they come back", async () => {
  const [ana] = await pair()
  ana.goOffline()
  const broken = breakBoth("abort")
  ana.type("WORDS")
  ana.close()
  await pass(1_000)
  broken.stop()
  await pass(5_000)
  const again = await open("ana")
  await again.offers("WORDS")
})

/** The unmerged text database is slow only once, past the time limit. */
function openUnmergedLate() {
  const { open: real } = IDBFactory.prototype
  let late = false
  const slow = vi.spyOn(IDBFactory.prototype, "open")
  slow.mockImplementation(function (this: IDBFactory, name, version) {
    if (late || !name.endsWith(":unmerged"))
      return real.call(this, name, version)
    late = true
    const answer = {} as IDBOpenDBRequest
    setTimeout(() => {
      const asked = real.call(this, name, version)
      asked.onsuccess = () =>
        answer.onsuccess?.call(answer, { target: asked } as unknown as Event)
    }, 3_100)
    return answer
  })
}

test("a database that was slow to open is opened again", async () => {
  const before = await open("ana")
  await pass(300)
  room.refuse = () => "shape"
  before.type("from yesterday")
  await before.offers("from yesterday")
  room.refuse = null
  before.close()
  await pass(100)
  openUnmergedLate()
  const [ana, bruno] = await pair()
  await ana.offers("from yesterday")
  await pass(2_000)
  await overwrite(ana, bruno, "WORDS")
  await ana.offers("from yesterday", "WORDS")
  await ana.saves()
  await pass(300)
  const again = await ana.reload()
  await again.offers("from yesterday", "WORDS")
})

test("a database deleted while the doc is open comes back with what the screen shows", async () => {
  const [ana, bruno] = await pair()
  await overwrite(ana, bruno, "before")
  await ana.saves()
  indexedDB.deleteDatabase(unmergedName("ana"))
  await pass(100)
  room.refuse = () => "shape"
  ana.type("after")
  await ana.offers("before", "after")
  room.refuse = null
  await until(() => ana.phase === "live", "start over")
  const again = await ana.reload()
  await again.offers("before", "after")
})

test("unmerged text that only another tab kept does not go away when this one empties the copy", async () => {
  const [ana, bruno] = await pair()
  const other = await open("ana")
  await other.sees("shared")
  const broken = breakUnmerged("abort")
  await overwrite(ana, bruno, "WORDS")
  await ana.saves()
  await pass(300)
  ana.crash()
  broken.stop()
  room.refuse = () => "shape"
  other.type("refused")
  await until(() => other.unmerged.length === 2, "offer both")
  room.refuse = null
  await until(() => other.phase === "live", "start over")
  const again = await other.reload()
  await until(() => again.unmerged.length === 2, "offer both")
  expect(again.unmerged.sort()).toEqual(["WORDS", "refused"])
})

test("a copy that is slow to be created again does not enter the document that came after", async () => {
  const bruno = await open("bruno")
  bruno.type("OLD TEXT")
  await bruno.saves()
  const [one, two] = await Promise.all([open("ana"), open("ana")])
  await two.sees("OLD TEXT")
  await pass(300)
  two.goOffline()
  bruno.close()
  await pass(50)
  room.rebuild()
  room.edit(typing("NEW PAGE"))
  await one.sees("NEW PAGE")
  one.close()
  await pass(100)
  // The disk as it is when another tab empties it.
  await onDisk(room, "ana", (rows) => rows.clear())
  await onDisk(room, "ana", (_, facts) => facts.clear())
  let writes = 0
  // The first finds out it is empty, and the second rebuilds the copy.
  const slow = breakCopies(room, "late", { strikes: () => ++writes === 2 })
  two.edit(erasing(1))
  await until(() => !two.view.hasCopy, "pass the time limit")
  await pass(2_000)
  slow.stop()
  two.crash()
  for (let i = 0; i < 2; i++) {
    const again = await open("ana")
    await pass(500)
    expect(again.text).toBe("NEW PAGE")
    again.close()
    await pass(100)
  }
  expect(room.text).toBe("NEW PAGE")
})

test("what another tab keeps while this one starts over is not deleted", async () => {
  const [one] = await pair()
  const two = await open("ana")
  await two.sees("shared")
  await pass(300)
  two.goOffline()
  const { deleteDatabase } = IDBFactory.prototype
  const busy = vi.spyOn(IDBFactory.prototype, "deleteDatabase")
  busy.mockImplementation(function (this: IDBFactory, name) {
    const late = {} as IDBOpenDBRequest
    setTimeout(() => {
      const asked = deleteDatabase.call(this, name)
      asked.onsuccess = () =>
        late.onsuccess?.call(late, { target: asked } as unknown as Event)
    }, 100)
    return late
  })
  room.refuse = () => "shape"
  one.type("refused")
  await one.offers("refused")
  room.refuse = null
  await pass(40)
  two.type("WORDS")
  await pass(60)
  expect(two.view).toMatchObject({ save: "local", hasCopy: true })
  two.crash()
  await until(() => one.phase === "live", "start over")
  one.close()
  await pass(200)
  const again = new Tab(room, "ana", { api: false })
  await again.sees("WORDS")
})

test("a discard in one tab does not take off the disk the text the other still has", async () => {
  const [one] = await pair()
  const two = await open("ana")
  await two.sees("shared")
  await pass(300)
  two.goOffline()
  two.type("from the second")
  await two.stores()
  room.refuse = () => "shape"
  one.type("refused")
  await until(() => one.unmerged.length > 0, "offer")
  room.refuse = null
  await until(() => one.phase === "live", "start over")
  await discardAll(one)
  await two.offers()
  await pass(100)
  expect(two.view.save).toBe("local")
  two.crash()
  one.close()
  await pass(100)
  const again = new Tab(room, "ana", { api: false })
  await again.sees("from the second")
})

test("unmerged text that arrives after the document has the text goes away by itself", async () => {
  const [ana] = await pair()
  const two = await open("ana")
  await two.sees("shared")
  await pass(300)
  const dead = breakCopies(room, "silent")
  ana.type("WORDS")
  await pass(5)
  ana.close()
  await two.sees("shared WORDS")
  await two.saves()
  // The tab that left waited for the disk, and only then set the text aside.
  await pass(4_000)
  expect(two.unmerged).toEqual([])
  dead.stop()
})

test("an offline tab does not drop the unmerged text of what it still sees in the document", async () => {
  const [ana, bruno] = await pair()
  const two = await open("ana")
  await two.sees("shared")
  ana.type("WORDS")
  await two.sees("WORDS")
  await pass(300)
  // The other tab still shows it, and the room never saved it.
  room.crash()
  two.goOffline()
  ana.goOffline()
  await bruno.enters()
  bruno.edit(replacing("another title"))
  await until(() => room.text === "another title", "replace")
  ana.goOnline()
  await ana.offers("WORDS")
  await two.offers("WORDS")
  await pass(1_000)
  expect(ana.unmerged).toEqual(["WORDS"])
})

test("without the copy, unmerged text on its way to the database is not a warning yet", async () => {
  const [ana, bruno] = await pair()
  const broken = breakBoth("abort")
  await overwrite(ana, bruno, "before")
  await until(() => ana.view.save === "unsaved", "warn")
  broken.stop()
  await until(() => ana.view.save === "saved", "keep", 10_000)
  expect(ana.view.hasCopy).toBe(false)
  const slow = breakUnmerged("late", { lateMs: 1_000 })
  room.refuse = () => "shape"
  const from = ana.views.length
  ana.type("after")
  await ana.offers("before", "after")
  room.refuse = null
  await until(() => ana.phase === "live", "start over")
  await ana.saves()
  expect(saysOf(ana, from)).not.toContain("unsaved")
  slow.stop()
})

const dropLast = (doc: Y.Doc) => bodyOf(doc).delete(bodyOf(doc).length - 1, 1)

test("a tab that sent a delete does not forget the ones the other made after it", async () => {
  const one = await open("ana")
  for (const text of ["one", "two", "three"])
    one.edit(adding(() => block("paragraph", text)))
  await one.saves()
  await pass(300)
  one.goOffline()
  one.edit(dropLast)
  await one.stores()
  // The second tab reads the first delete, and only then does the first tab make another.
  const two = new Tab(room, "ana", { api: false })
  await until(() => two.isReady, "open from the copy")
  one.edit(dropLast)
  await one.stores()
  two.api = true
  await until(() => !room.text.includes("three"), "send")
  await two.saves()
  await pass(300)
  two.type("!")
  await two.saves()
  await pass(300)
  one.crash()
  two.close()
  await pass(100)
  const again = new Tab(room, "ana", { api: false })
  await until(() => again.isReady, "open from the copy")
  expect(room.text).toContain("two")
  expect(again.text).not.toContain("two")
  expect(again.view.save).toBe("local")
})

test("what changes nothing re-renders no tab", async () => {
  const [one] = await pair()
  room.refuse = () => "shape"
  one.type("refused")
  await one.offers("refused")
  room.refuse = null
  await until(() => one.phase === "live", "start over")
  const two = await open("ana")
  await two.offers("refused")
  await two.saves()
  await pass(300)
  const counts = [one, two].map((tab) => tab.views.length)
  await one.session.discard("none")
  await two.session.discard("none")
  await pass(100)
  expect([one, two].map((tab) => tab.views.length)).toEqual(counts)
})

test("while unmerged text goes to the disk, the screen does not say it is saved", async () => {
  const [ana, bruno] = await pair()
  const slow = breakBoth("late", { lateMs: 1_000 })
  bruno.edit(replacing("another title"))
  await pass(5)
  ana.type("WORDS")
  await ana.offers("WORDS")
  const from = ana.views.length - 1
  await pass(900)
  expect(saysOf(ana, from)).toEqual(new Set(["saving"]))
  await ana.saves()
  slow.stop()
  ana.crash()
  const again = await open("ana")
  await again.offers("WORDS")
})
