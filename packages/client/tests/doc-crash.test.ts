import { packDoc, readDoc } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test } from "vitest"
import * as Y from "yjs"
import { FakeRoom, textOf } from "./doc-room.ts"
import {
  adding,
  block,
  bodyOf,
  erasing,
  lastText,
  pass,
  setUp,
  Tab,
  type TabOptions,
  tearDown,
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

/** A doc the room saved, with these people in it. */
async function together<T extends readonly string[]>(...people: T) {
  const tabs = await Promise.all(people.map((person) => open(person)))
  tabs[0]?.type("shared ")
  await Promise.all(tabs.map((tab) => tab.sees("shared")))
  await Promise.all(tabs.map((tab) => tab.saves()))
  await pass(300)
  return tabs as { [K in keyof T]: Tab }
}

/** Whose characters the last `all` of this tab carries. */
function lastAllOf(tab: Tab): number[] {
  const all = tab.wire.messages("all").at(-1)
  if (!all) throw new Error("no all")
  return [...Y.parseUpdateMeta(all.data).to.keys()]
}

const alls = (tab: Tab) => tab.wire.messages("all").length
const everOffered = (tab: Tab) => tab.views.some((v) => v.unmerged.length > 0)
const everSaved = (tab: Tab, from: number) =>
  tab.views.slice(from).some((v) => v.save === "saved")

/** What this browser keeps, without the room. */
async function storedBy(person: string): Promise<string> {
  const tab = new Tab(room, person, { api: false })
  await until(() => tab.isReady, "open from the copy")
  const { text } = tab
  tab.close()
  await pass(50)
  return text
}

test.each(["crash", "doze"] as const)(
  "what the room forgot (%s) comes back from whoever wrote it, with nothing unmerged",
  async (how) => {
    const [ana, bruno] = await together("ana", "bruno")
    const from = ana.views.length
    ana.type("from Ana")
    await bruno.sees("from Ana")
    room[how]()
    expect(room.text).toBe("shared ")
    await pass(1_000)
    expect(everSaved(ana, from)).toBe(false)
    await ana.saves()
    await bruno.saves()
    expect(textOf(room.onDisk)).toBe("shared from Ana")
    expect([ana.text, bruno.text]).toEqual([room.text, room.text])
    expect([ana, bruno].some(everOffered)).toBe(false)
  },
)

test("whoever comes back first sends only their own, and the doc merges", async () => {
  const [ana, bruno] = await together("ana", "bruno")
  ana.type("from Ana")
  await bruno.sees("from Ana")
  room.crash()
  ana.goOffline()
  bruno.type(" and from Bruno")
  await bruno.enters()
  await pass(3_000)
  // His text sits right after hers, which the room does not have.
  expect(lastAllOf(bruno)).toEqual([bruno.doc.clientID])
  expect(room.text).toBe("shared ")
  expect(bruno.view.save).toBe("saving")
  ana.goOnline()
  await ana.saves()
  await bruno.saves()
  expect(textOf(room.onDisk)).toBe("shared from Ana and from Bruno")
  expect([ana, bruno].some(everOffered)).toBe(false)
  expect(lastAllOf(ana)).toEqual([ana.doc.clientID])
})

test("what waited for characters that never come back becomes unmerged text, and only that", async () => {
  const [ana, bruno] = await together("ana", "bruno")
  ana.type("from Ana")
  await bruno.sees("from Ana")
  room.crash()
  ana.goOffline()
  bruno.edit((doc) => bodyOf(doc).insert(0, [block("heading", "his title")]))
  bruno.type(" and from Bruno")
  await bruno.enters()
  await pass(50_000)
  expect(bruno.view.save).toBe("saving")
  expect(everOffered(bruno)).toBe(false)
  await bruno.offers("and from Bruno")
  expect(bruno.view.unmerged[0]?.why).toBe("gap")
  // The room already had what did not depend on them, and his screen now shows the room's.
  await bruno.enters()
  await bruno.saves()
  expect(room.text).toBe("his title\nshared ")
  expect(bruno.text).toBe(room.text)
  bruno.type("more")
  await bruno.saves()
  expect(textOf(room.onDisk)).toBe("his title\nshared more")
  expect(bruno.unmerged).toEqual(["and from Bruno"])
})

test("deleting characters the room lost ends up saved, even if they never come back", async () => {
  const [ana, bruno] = await together("ana", "bruno")
  ana.type("from Ana")
  await bruno.sees("from Ana")
  room.crash()
  ana.goOffline()
  bruno.edit(erasing(4))
  await bruno.enters()
  await pass(30_000)
  expect(bruno.view.save).toBe("saving")
  await until(() => bruno.view.save === "saved", "give up", 40_000)
  expect(everOffered(bruno)).toBe(false)
  ana.goOnline()
  await until(() => textOf(room.onDisk) === "shared from Ana", "come back")
  await until(() => textOf(room.onDisk) === "shared from", "delete again")
  expect([ana.text, bruno.text]).toEqual(["shared from", "shared from"])
})

test("what the room lost and then refused becomes unmerged text, with another edit on the way", async () => {
  const [ana, bruno] = await together("ana", "bruno")
  ana.type("from Ana")
  await bruno.sees("from Ana")
  const before = ana.wire.messages("edit").length
  ana.edit((doc) => lastText(doc).delete(0, 1))
  await until(() => ana.wire.messages("edit").length > before, "send")
  // It has not arrived yet: it enters the room that already forgot the rest.
  room.doze()
  room.refuse = (update) =>
    Y.decodeUpdate(update).structs.length ? "shape" : null
  await ana.offers("from Ana")
  room.refuse = null
  await ana.enters()
  await ana.saves()
  expect(ana.text).toBe("hared ")
  expect(textOf(room.onDisk)).toBe("hared ")
})

test("a read-only person does not answer the room, and their doc still ends up right", async () => {
  room.access.set("user:bruno", "read")
  const [ana, bruno] = await together("ana", "bruno")
  ana.type("from Ana")
  await bruno.sees("from Ana")
  room.doze()
  await ana.saves()
  await pass(300)
  expect(bruno.wire.got).toContain("ask")
  expect(alls(bruno)).toBe(0)
  expect(bruno.opens).toBe(1)
  expect(bruno.text).toBe("shared from Ana")
  expect(bruno.view.save).toBe("saved")
})

test.each(["crash", "doze"] as const)(
  "a locked tab does not count as saved what the room forgot (%s) from the other",
  async (how) => {
    const [bruno, older] = await together("bruno", "ana")
    const newer = await open("ana", { editor: 2 })
    newer.type("from the other tab ")
    await older.sees("from the other tab")
    bruno.wire.cut()
    room.setEditor(2)
    await until(() => older.phase === "readonly:editor", "lock")
    await older.saves()
    newer.type("lost")
    await older.sees("lost")
    room[how]()
    newer.crash()
    const from = older.views.length
    await until(() => older.phase === "readonly:editor", "come back")
    // The room saves something else, and tells everyone.
    room.edit(adding(() => block("paragraph", "from the API")))
    await older.sees("from the API")
    await pass(3_000)
    const { got } = older.wire
    expect(got.lastIndexOf("saved")).toBeGreaterThan(got.lastIndexOf("edit"))
    expect(everSaved(older, from)).toBe(false)
    const again = await open("ana", { editor: 2 })
    await Promise.all([again.saves(), older.saves()])
    expect(textOf(room.onDisk)).toContain("lost")
    expect(older.text).toBe(room.text)
    expect([older, again].some(everOffered)).toBe(false)
  },
)

test("one request from the room gets one answer, with everything it misses", async () => {
  const [ana] = await together("ana")
  const before = alls(ana)
  ana.type("one ")
  await pass(100)
  ana.type("two ")
  await pass(100)
  room.doze()
  ana.type("three")
  await ana.saves()
  await pass(6_000)
  expect(alls(ana) - before).toBe(1)
  expect(textOf(room.onDisk)).toBe("shared one two three")
  expect(everOffered(ana)).toBe(false)
})

test("the person's other tab gives back what only it still has", async () => {
  const [ana, two, bruno] = await together("ana", "ana", "bruno")
  ana.type("from the other tab")
  await two.sees("from the other tab")
  await bruno.sees("from the other tab")
  room.crash()
  ana.crash()
  const from = two.views.length
  await two.enters()
  expect(everSaved(two, from)).toBe(false)
  await two.saves()
  await bruno.saves()
  expect(textOf(room.onDisk)).toBe("shared from the other tab")
  expect(bruno.text).toBe(room.text)
  expect([two, bruno].some(everOffered)).toBe(false)
})

test.each(["crash", "doze"] as const)(
  "the other tab does not first swap its page for the room's, which has a fresh snapshot (%s)",
  async (how) => {
    const [ana, two] = await together("ana", "ana")
    room.snapshot()
    await pass(100)
    ana.type("from the other tab")
    await two.sees("from the other tab")
    const { doc } = two
    room[how]()
    ana.crash()
    const from = two.views.length
    await two.enters()
    await pass(1_000)
    expect(everSaved(two, from)).toBe(false)
    await two.saves()
    expect(textOf(room.onDisk)).toBe("shared from the other tab")
    expect(two.doc).toBe(doc)
    expect(everOffered(two)).toBe(false)
  },
)

test("two tabs of one person that lost the room do not send the text twice", async () => {
  const [ana, two] = await together("ana", "ana")
  ana.type("from one")
  await two.sees("from one")
  two.edit((doc) => bodyOf(doc).push([block("paragraph", "from another")]))
  await ana.sees("from another")
  room.crash()
  await Promise.all([ana.enters(), two.enters()])
  await Promise.all([ana.saves(), two.saves()])
  await pass(3_000)
  expect(textOf(room.onDisk)).toBe("shared from one\nfrom another")
  expect([ana.text, two.text]).toEqual([room.text, room.text])
  expect([ana, two].some(everOffered)).toBe(false)
  expect(await storedBy("ana")).toBe(room.text)
})

test("the characters of someone who never came back leave everyone else's screen and copy", async () => {
  room.access.set("user:bruno", "read")
  const [ana, bruno] = await together("ana", "bruno")
  ana.type("lost")
  await bruno.sees("lost")
  await pass(300)
  room.crash()
  ana.goOffline()
  await bruno.enters()
  await pass(300)
  // He still shows them: nothing says the author will not come back.
  expect(bruno.text).toBe("shared lost")
  room.snapshot()
  await until(() => bruno.text === "shared ", "settle")
  await bruno.enters()
  await pass(1_000)
  expect(bruno.opens).toBe(3)
  expect(everOffered(bruno)).toBe(false)
  expect(bruno.view).toMatchObject({ save: "saved", hasCopy: true })
  expect(await storedBy("bruno")).toBe("shared ")
})

test("a tab that settles does not delete from the copy what another tab is still to send", async () => {
  const [bruno, ana, two] = await together("bruno", "ana", "ana")
  bruno.type("lost")
  await two.sees("lost")
  room.crash()
  bruno.goOffline()
  two.goOffline()
  two.edit(adding(() => block("paragraph", "offline")))
  await two.stores()
  await ana.enters()
  await pass(300)
  room.snapshot()
  await until(() => ana.text === "shared ", "settle")
  await pass(300)
  two.crash()
  const again = await open("ana")
  await again.saves()
  expect(room.text).toContain("offline")
  expect(again.unmerged).toEqual([])
})

test("what the room had already saved when it asked is saved", async () => {
  const [ana] = await together("ana")
  ana.wire.loses.add("saved")
  ana.type("saved with no notice")
  await until(() => textOf(room.onDisk) !== "shared ", "save")
  await pass(1_200)
  expect(ana.view.save).toBe("saving")
  ana.wire.loses.clear()
  const at = ana.wire.sent.length
  ana.wire.say(packDoc("ask", 0, Y.encodeStateVector(room.doc)))
  await pass(20)
  const all = ana.wire.sent.slice(at).map((frame) => readDoc(frame as never))
  expect(all.map((message) => message?.t)).toEqual(["all"])
  expect(lastAllOf(ana)).toEqual([])
  await ana.saves()
})

test("writing inside a colleague's characters as the room comes back does not contradict them", async () => {
  const [ana, bruno] = await together("ana", "bruno")
  ana.type("from Ana")
  await bruno.sees("from Ana")
  room.doze()
  bruno.edit((doc) => lastText(doc).insert(11, "[bruno]"))
  await Promise.all([ana.saves(), bruno.saves()])
  expect(textOf(room.onDisk)).toBe("shared from[bruno] Ana")
  expect([ana.text, bruno.text]).toEqual([room.text, room.text])
  for (const { person, update } of room.log)
    for (const client of Y.parseUpdateMeta(update).to.keys())
      expect(room.owners.get(client)).toBe(person)
})
