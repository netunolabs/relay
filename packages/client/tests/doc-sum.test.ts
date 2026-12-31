import { packDoc } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type * as Y from "yjs"
import { FakeRoom, textOf } from "./doc-room.ts"
import {
  answerSlowly,
  block,
  bodyOf,
  erasing,
  lastText,
  pass,
  setUp,
  Tab,
  tearDown,
  typing,
  until,
} from "./doc-tab.ts"

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(tearDown)

const open = (person: string) => Tab.open(room, person)

/** How the characters of `tangle` end up for whoever got them little by little. */
const LIVE = "aybz"
/** And for whoever opens the doc at once. */
const REOPENED = "azyb"

type Side = "origin" | "rightOrigin"

const firstText = (doc: Y.Doc) =>
  (bodyOf(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText

/** A character with one neighbor fewer than Yjs would give. */
const odd = (client: number, letter: string, side: Side) =>
  room.edit((doc) => {
    doc.clientID = client
    firstText(doc).insert(1, letter)
    Object.assign(doc.store.clients.get(client)?.at(-1) ?? {}, { [side]: null })
  })

/**
 * A line at the start where the order of two characters depends on who reads them, and on the
 * numbers.
 */
function tangle() {
  room.edit((doc) => {
    doc.clientID = 100
    bodyOf(doc).insert(0, [block("paragraph", "ab")])
  })
  odd(200, "z", "rightOrigin")
  odd(201, "y", "origin")
}

const everOffered = (tab: Tab) => tab.views.some((v) => v.unmerged.length > 0)

/** It started over only once, shows what the room shows and never offered unmerged text. */
function expectHealed(tab: Tab, restarts = 1) {
  expect(tab.text).toBe(room.text)
  expect(tab.opens).toBe(restarts + 1)
  expect(everOffered(tab)).toBe(false)
  expect(tab.echoes).toBe(0)
}

/** What this browser keeps, without the room. */
async function storedBy(person: string): Promise<string> {
  const tab = new Tab(room, person, { api: false })
  await until(() => tab.isReady, "open from the copy")
  const { text } = tab
  tab.close()
  await pass(50)
  return text
}

/** The frames from the room since it answered this tab's last request. */
const heardBy = ({ wire: { got } }: Tab) => got.slice(got.lastIndexOf("doc"))

/** The browser has idle time only when the test says so. */
function stubIdle() {
  const waiting: (() => void)[] = []
  vi.stubGlobal("requestIdleCallback", (work: () => void) => waiting.push(work))
  return () => {
    for (const work of waiting.splice(0)) work()
  }
}

test("whoever reads the doc in another order starts over, and goes on with the room's", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  tangle()
  await Promise.all([ana.sees(LIVE), bruno.sees(LIVE)])
  await pass(100)
  const { doc, key } = ana.view
  room.snapshot()
  expect(room.text).toContain(REOPENED)
  await Promise.all([ana.sees(REOPENED), bruno.sees(REOPENED)])
  await Promise.all([ana.enters(), bruno.enters()])
  await pass(500)
  expectHealed(ana)
  expectHealed(bruno)
  expect(ana.view).toMatchObject({ save: "saved", hasCopy: true })
  expect(ana.view.key).not.toBe(key)
  expect(textOf(doc as Y.Doc)).toContain(LIVE)

  ana.type("more")
  await bruno.sees(`${REOPENED}\nmore`)
  await ana.saves()
  expect(await storedBy("ana")).toBe(room.text)
})

test("when the doc is slow to arrive after a restart, the copy still ends up right", async () => {
  answerSlowly()
  const ana = await open("ana")
  tangle()
  await ana.sees(LIVE)
  await pass(300)
  room.snapshot()
  await ana.sees(REOPENED)
  await ana.enters()
  await pass(500)
  expectHealed(ana)
  ana.close()
  await pass(50)
  expect(await storedBy("ana")).toBe(room.text)
})

test("coming back with a copy from before the snapshot, a tab settles as it enters", async () => {
  const ana = await open("ana")
  // The copy merges once. After that, each edit is a row of it.
  await pass(300)
  tangle()
  await ana.sees(LIVE)
  await pass(300)
  ana.close()
  await pass(50)
  room.snapshot()
  const again = new Tab(room, "ana")
  await again.sees(LIVE)
  await again.sees(REOPENED)
  await pass(500)
  expectHealed(again)
  expect(await storedBy("ana")).toBe(room.text)
})

test("an equal sum changes nothing", async () => {
  const ana = await open("ana")
  ana.type("a sample ")
  ana.edit((doc) => lastText(doc).format(2, 6, { bold: true }))
  await ana.saves()
  await pass(300)
  const { view } = ana
  const shown = ana.views.length
  for (let i = 0; i < 3; i++) {
    room.snapshot()
    await pass(100)
  }
  expect(ana.wire.got.filter((kind) => kind === "sum")).toHaveLength(3)
  expect(ana.view).toBe(view)
  expect(ana.views).toHaveLength(shown)
  expect(ana.opens).toBe(1)
})

test.each<[string, (doc: Y.Doc) => void]>([
  ["a text", typing(" from Ana")],
  ["a delete", erasing(4)],
])("with %s still to confirm, it waits for the next sum", async (_, work) => {
  const ana = await open("ana")
  room.edit(typing("the page"))
  tangle()
  await ana.sees(LIVE)
  await pass(100)
  const { doc } = ana
  ana.wire.loses.add("saved")
  ana.edit(work)
  const mine = ana.text
  room.tellSum("from before")
  await pass(200)
  room.snapshot()
  await pass(200)
  expect(ana.wire.got.filter((kind) => kind === "sum")).toHaveLength(2)
  expect(ana.view.save).toBe("saving")
  expect(ana.doc).toBe(doc)
  expect(ana.text).toBe(mine)

  ana.wire.loses.clear()
  ana.edit(typing("!"))
  await ana.saves()
  room.snapshot()
  await ana.sees(REOPENED)
  await ana.enters()
  await pass(100)
  expectHealed(ana)
  expect(ana.text).toBe(`${mine.replace(LIVE, REOPENED)}!`)
})

test("what has not even left the tab also waits", async () => {
  const ana = await open("ana")
  await pass(100)
  const { doc } = ana
  ana.type("a")
  room.tellSum("wrong")
  for (const letter of "bcdefgh") {
    await pass(5)
    ana.type(letter)
    room.tellSum("wrong")
  }
  await pass(1)
  expect(ana.doc).toBe(doc)
  room.sum = null
  await ana.saves()
  expect(room.text).toBe("abcdefgh")
  expect(ana.opens).toBe(1)
})

test("a read-only person also settles, in a doc with formatting", async () => {
  room.access.set("user:lia", "read")
  room.edit(typing("one two three"))
  const [ana, bruno, lia] = await Promise.all(["ana", "bruno", "lia"].map(open))
  if (!ana || !bruno || !lia) throw new Error("no tabs")
  for (const tab of [ana, bruno])
    tab.edit((doc) => lastText(doc).format(0, 7, { bold: true }))
  await Promise.all([ana.saves(), bruno.saves()])
  await pass(100)
  // Yjs cleaned up the formatting for the read-only person too.
  expect(lia.sheet.copy.ledger.strays.any).toBe(true)
  room.snapshot()
  await pass(100)
  expect(lia.opens).toBe(1)

  tangle()
  await lia.sees(LIVE)
  room.snapshot()
  await lia.sees(REOPENED)
  await lia.enters()
  await pass(300)
  expect(lia.phase).toBe("readonly:permission")
  expectHealed(lia)
})

test("a locked editor settles, if it changed nothing by itself", async () => {
  const old = await open("ana")
  room.setEditor(2)
  await until(() => old.phase === "readonly:editor", "lock")
  tangle()
  await old.sees(LIVE)
  room.snapshot()
  await old.sees(REOPENED)
  await old.enters()
  await pass(300)
  expect(old.phase).toBe("readonly:editor")
  expectHealed(old)
})

test.each<[string, (doc: Y.Doc) => void]>([
  ["wrote", typing(" alone")],
  ["deleted", erasing(1)],
])(
  "what a locked editor %s by itself leaves the screen with the next sum",
  async (_, work) => {
    const old = await open("ana")
    room.edit(typing("of the page"))
    await old.sees("of the page")
    room.setEditor(2)
    await until(() => old.phase === "readonly:editor", "lock")
    old.sneak(work)
    expect(old.text).not.toBe(room.text)
    room.snapshot()
    await until(() => old.opens === 2, "start over")
    await old.enters()
    await pass(300)
    expect(old.phase).toBe("readonly:editor")
    expectHealed(old)
  },
)

const LISTS = new Set(["bulletList"])

/** This tab's editor removes by itself every list this function calls wrong. */
function tidies(tab: Tab, isWrong: (list: Y.XmlElement) => boolean) {
  const tidy = (doc: Y.Doc) => {
    const all = bodyOf(doc).toArray() as Y.XmlElement[]
    const at = all.findIndex((b) => LISTS.has(b.nodeName) && isWrong(b))
    if (at >= 0) tab.sneak(() => bodyOf(doc).delete(at, 1))
  }
  const seen = new WeakSet<Y.Doc>()
  const meet = () => {
    const { doc } = tab.view
    if (!doc || !tab.isReady || seen.has(doc)) return
    seen.add(doc)
    doc.on("update", (_: unknown, origin: unknown) => {
      if (origin !== "editor")
        setTimeout(() => tab.view.doc === doc && tidy(doc))
    })
    tidy(doc)
  }
  meet()
  tab.handle.subscribe(meet)
}

/** The whole text, with what is inside the lists. */
const pageOf = (doc: Y.Doc) => bodyOf(doc).toString()

const isEmpty = (list: Y.XmlElement) => list.length === 0

/** A list at the end of the doc, with one item per text. */
const listing =
  (...texts: string[]) =>
  (doc: Y.Doc) => {
    const list = block("bulletList")
    list.insert(
      0,
      texts.map((text) => block("listItem", text)),
    )
    bodyOf(doc).push([list])
  }

const listIn = (doc: Y.Doc) =>
  bodyOf(doc)
    .toArray()
    .find((b) => LISTS.has((b as Y.XmlElement).nodeName)) as Y.XmlElement

async function reads(person: string) {
  room.access.set(`user:${person}`, "read")
  const lia = await open(person)
  tidies(lia, isEmpty)
  return lia
}

test("a read-only person whose screen dropped an emptied list still settles later", async () => {
  const [ana, lia] = [await open("ana"), await reads("lia")]
  room.edit(listing("one", "two"))
  const has = (tab: Tab) => () => pageOf(tab.doc).includes("two")
  await Promise.all([until(has(ana), "see"), until(has(lia), "see")])
  // Each one removes an item, at the same time, and only then does Ana's editor remove the list.
  ana.edit((doc) => listIn(doc).delete(0, 1))
  room.edit((doc) => listIn(doc).delete(1, 1))
  await until(() => lia.sheet.copy.ledger.strays.any, "Lia removes the list")
  ana.edit((doc) => bodyOf(doc).delete(bodyOf(doc).length - 1, 1))
  await ana.saves()
  await pass(100)
  room.snapshot()
  await pass(300)
  expect(lia.opens).toBe(1)

  tangle()
  await lia.sees(LIVE)
  room.snapshot()
  await lia.sees(REOPENED)
  await lia.enters()
  await pass(300)
  expectHealed(lia)
})

test("a read-only person sees the item that enters a list their editor had removed", async () => {
  const lia = await reads("lia")
  room.edit(listing())
  await until(() => lia.sheet.copy.ledger.strays.any, "remove the list")
  room.snapshot()
  await until(() => lia.opens === 2, "start over")
  await lia.enters()
  await pass(300)
  // The empty list goes away again, and starting over again would not help.
  room.snapshot()
  await pass(300)
  expect(lia.opens).toBe(2)
  room.edit((doc) => listIn(doc).insert(0, [block("listItem", "the item")]))
  await pass(100)
  expect(pageOf(lia.doc)).not.toContain("the item")
  room.snapshot()
  await until(() => lia.opens === 3, "start over again")
  await lia.enters()
  await pass(300)
  expectHealed(lia, 2)
  expect(pageOf(lia.doc)).toContain("the item")
})

test("an editor that never shows the room's text starts over only a few times", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  room.access.set("user:lia", "read")
  const lia = await open("lia")
  tidies(lia, () => true)
  room.edit(listing("one"))
  for (let i = 0; i < 9; i++) {
    room.edit((doc) => firstText(doc).insert(0, "a"))
    room.snapshot()
    await pass(1_000)
    expect(lia.phase).toBe("readonly:permission")
  }
  expect(lia.opens).toBe(1 + 3)
  expect(errors).toHaveBeenCalledTimes(1)
  expect(lia.text).toContain("a".repeat(9))
})

test("if starting over does not help, it stops comparing and the doc goes on", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const ana = await open("ana")
  ana.type("the page")
  await ana.saves()
  await pass(100)
  room.tellSum("impossible")
  await until(() => ana.opens === 2, "start over")
  await ana.enters()
  await until(() => errors.mock.calls.length > 0, "give up")
  const { doc } = ana
  for (let i = 0; i < 5; i++) {
    room.tellSum(`impossible ${i}`)
    await pass(100)
  }
  room.snapshot()
  await pass(100)
  room.tellSum("impossible")
  await pass(1_000)
  ana.wire.cut()
  await ana.enters()
  await pass(1_000)
  expect(ana.doc).toBe(doc)
  expect(errors).toHaveBeenCalledTimes(1)
  expect(ana.isEditable).toBe(true)
  expect(ana.view.save).toBe("saved")
  expect(everOffered(ana)).toBe(false)
  ana.type(" goes on")
  await ana.saves()
  expect(room.text).toBe("the page goes on")
})

/** The doc changes, the snapshot goes out, and this tab ends up different from it. */
async function strays(tab: Tab) {
  tangle()
  await until(() => tab.text === room.text, "receive")
  room.snapshot()
  expect(tab.text).not.toBe(room.text)
}

/**
 * The clock moves, and the tab works only at the end: step by step, minutes would take too long.
 */
async function later(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * 60_000)
  await pass(50)
}

test("two differences in a row, with no matching sum in between, are both settled", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const ana = await open("ana")
  for (let i = 1; i <= 2; i++) {
    await strays(ana)
    room.sum = null
    await until(() => ana.opens === i + 1, `start over ${i}`)
    await ana.enters()
    await pass(50)
    expect(heardBy(ana)).not.toContain("sum")
  }
  expectHealed(ana, 2)
  expect(errors).not.toHaveBeenCalled()
})

test("after three restarts in a few minutes it waits, and does not give up for good", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const ana = await open("ana")
  for (let i = 1; i <= 3; i++) {
    await strays(ana)
    await until(() => ana.opens === i + 1, `start over ${i}`)
    await ana.enters()
    await pass(50)
  }
  expectHealed(ana, 3)
  await strays(ana)
  for (let i = 0; i < 3; i++) {
    room.edit(typing("more"))
    room.snapshot()
    await pass(500)
    expect(ana.opens).toBe(4)
  }
  expect(errors).toHaveBeenCalledTimes(1)
  expect(ana.isEditable).toBe(true)
  await later(11)
  room.snapshot()
  await until(() => ana.opens === 5, "start over later")
  await ana.enters()
  await pass(100)
  expect(ana.text).toBe(room.text)
  expect(everOffered(ana)).toBe(false)
})

test("starting over for a sum does not count as starting over for a refusal", async () => {
  const ana = await open("ana")
  for (let i = 1; i <= 3; i++) {
    await strays(ana)
    await until(() => ana.opens === i + 1, `start over ${i}`)
    await ana.enters()
    await pass(50)
  }
  expectHealed(ana, 3)
  for (let i = 0; i < 3; i++) {
    room.refuse = () => "shape"
    ana.type(`refused ${i}`)
    await until(() => ana.view.unmerged.length === i + 1, "offer")
    room.refuse = null
    await ana.enters()
  }
  expect(ana.text).toBe(room.text)
})

test("two wrong tabs start over once each, and the copy ends up right", async () => {
  const [one, two] = await Promise.all([open("ana"), open("ana")])
  tangle()
  await Promise.all([one.sees(LIVE), two.sees(LIVE)])
  await pass(300)
  room.snapshot()
  await Promise.all([one.sees(REOPENED), two.sees(REOPENED)])
  await Promise.all([one.enters(), two.enters()])
  await pass(500)
  for (let i = 0; i < 3; i++) {
    room.snapshot()
    await pass(300)
  }
  for (const tab of [one, two]) {
    expectHealed(tab)
    expect(tab.view.hasCopy).toBe(true)
  }
  expect(await storedBy("ana")).toBe(room.text)

  const third = await open("ana")
  await pass(500)
  expectHealed(third, 0)
})

test.each<[string, (tab: Tab) => void, (tab: Tab) => void]>([
  [
    "offline",
    (tab) => tab.goOffline(),
    (tab) => {
      tab.goOnline()
    },
  ],
  [
    "waiting for the room",
    (tab) => void tab.wire.loses.add("saved"),
    (tab) => {
      tab.wire.loses.clear()
      tab.type("!")
    },
  ],
])(
  "one tab starts over, and the text of the other, %s, is not lost",
  async (_, holds, frees) => {
    const [one, two] = await Promise.all([open("ana"), open("ana")])
    tangle()
    await Promise.all([one.sees(LIVE), two.sees(LIVE)])
    await pass(300)
    holds(two)
    two.type(" from the second")
    await pass(300)
    const { doc } = two
    const mine = two.text
    room.snapshot()
    await one.sees(REOPENED)
    await one.enters()
    await pass(300)
    expect(two.doc).toBe(doc)
    expect(two.text).toBe(mine)
    expect(await storedBy("ana")).toContain("from the second")

    frees(two)
    await until(() => room.text.includes("from the second"), "send")
    await two.saves()
    room.snapshot()
    await pass(1_000)
    expect(room.text).toContain(REOPENED)
    for (const tab of [one, two]) {
      expect(tab.text).toBe(room.text)
      expect(tab.opens).toBeLessThanOrEqual(3)
      expect(everOffered(tab)).toBe(false)
    }
    expect(await storedBy("ana")).toBe(room.text)
  },
)

test("if the other tab dies without sending, its text goes in at the next opening", async () => {
  const [one, two] = await Promise.all([open("ana"), open("ana")])
  tangle()
  await Promise.all([one.sees(LIVE), two.sees(LIVE)])
  await pass(300)
  two.goOffline()
  two.type(" from the second")
  await two.stores()
  room.snapshot()
  await one.sees(REOPENED)
  await one.enters()
  await pass(300)
  two.crash()
  expectHealed(one)

  const again = await one.reload()
  await again.enters()
  await again.saves()
  await pass(300)
  expect(room.text).toBe(`${REOPENED}\n from the second`)
  expect(again.text).toBe(room.text)
  expect(everOffered(again)).toBe(false)
})

test("what the other tab deleted offline stays deleted, also when it reloads", async () => {
  const [one, two] = await Promise.all([open("ana"), open("ana")])
  room.edit(typing("stays, goes"))
  tangle()
  await Promise.all([one.sees(LIVE), two.sees(LIVE)])
  await pass(300)
  two.goOffline()
  two.edit(erasing(6))
  await two.stores()
  room.snapshot()
  await one.sees(REOPENED)
  await one.enters()
  await pass(300)

  const again = await two.reload({ online: true })
  await again.enters()
  await again.saves()
  await pass(500)
  expect(room.text).toBe(`${REOPENED}\nstays`)
  expect([one.text, again.text]).toEqual([room.text, room.text])
  expect([one, again].some(everOffered)).toBe(false)
})

test("a sum that arrives before the doc, or is lost in the drop, does not count", async () => {
  const ana = await open("ana")
  ana.type("the page")
  await ana.saves()
  await pass(100)
  const { doc } = ana
  room.tellSum("wrong")
  ana.goOffline()
  await pass(50)
  expect(ana.doc).toBe(doc)

  ana.goOnline()
  await until(() => ana.opens === 2, "dial")
  ana.wire.loses.add("all")
  await until(() => heardBy(ana).includes("ask"), "open")
  ana.wire.say({ t: "sum", sum: "wrong" })
  await until(() => heardBy(ana).includes("sum"), "hear the sum")
  await pass(100)
  expect(ana.view.provider?.synced).toBe(false)
  expect(ana.doc).toBe(doc)

  room.sum = null
  ana.wire.cut()
  await ana.enters()
  await pass(300)
  expect(ana.doc).toBe(doc)
  expect(ana.text).toBe("the page")
})

test("a drop in the middle of a restart still brings the right text", async () => {
  const ana = await open("ana")
  tangle()
  await ana.sees(LIVE)
  await pass(100)
  room.snapshot()
  await until(() => ana.opens === 2, "start over")
  ana.goOffline()
  await pass(2_000)
  expect(ana.isReady).toBe(false)
  ana.goOnline()
  await ana.enters()
  await ana.sees(REOPENED)
  await pass(500)
  expect(ana.text).toBe(room.text)
  expect(everOffered(ana)).toBe(false)
})

test("the calculation waits for the browser to be idle", async () => {
  const idle = stubIdle()
  const ana = await open("ana")
  tangle()
  await ana.sees(LIVE)
  room.snapshot()
  await pass(300)
  expect(ana.text).toContain(LIVE)
  idle()
  await ana.sees(REOPENED)
})

test.each<[string, (ana: Tab) => unknown]>([
  [
    "an edit arrives",
    (ana) => {
      room.edit(typing("from someone else"))
      return ana.sees("from someone else")
    },
  ],
  [
    "the person writes",
    (ana) => {
      ana.wire.loses.add("saved")
      ana.type("and this")
    },
  ],
  ["the connection drops", (ana) => ana.wire.cut()],
])("if %s before that, the sum no longer counts", async (_, happens) => {
  const idle = stubIdle()
  const ana = await open("ana")
  room.edit(typing("the page "))
  await ana.sees("the page")
  await pass(100)
  const { doc } = ana
  room.tellSum("wrong")
  await pass(20)
  await happens(ana)
  idle()
  room.sum = null
  await pass(300)
  expect(ana.doc).toBe(doc)
})

test("a sum that arrives before the confirmation does not count after it", async () => {
  const idle = stubIdle()
  const ana = await open("ana")
  await pass(100)
  const { doc } = ana
  ana.type("on the way")
  room.tellSum("from before")
  await until(() => heardBy(ana).includes("sum"), "hear the sum")
  expect(ana.view.save).toBe("saving")
  await ana.saves()
  idle()
  await pass(100)
  expect(ana.doc).toBe(doc)
})

test("a closed doc compares nothing any more", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const idle = stubIdle()
  const ana = await open("ana")
  room.edit(typing("the page"))
  await ana.sees("the page")
  room.tellSum("wrong")
  await pass(100)
  idle()
  await until(() => ana.opens === 2, "start over")
  const synced = () => ana.view.provider?.synced
  await until(() => synced() && heardBy(ana).includes("sum"), "hear the sum")
  ana.close()
  await pass(20)
  idle()
  expect(errors).not.toHaveBeenCalled()
})

test("a frame this version does not know is ignored", async () => {
  const ana = await open("ana")
  await pass(100)
  const { view } = ana
  ana.wire.say({ t: "future", sum: "x" })
  const strange = packDoc("edit", 0, new Uint8Array([1, 2, 3]))
  strange[0] = 99
  ana.wire.say(strange)
  await pass(100)
  expect(ana.view).toBe(view)
  ana.type("more")
  await ana.saves()
  expect(room.text).toBe("more")
})

function seeded(seed: number): (max: number) => number {
  let state = seed
  return (max) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff
    return Math.floor((state / 0x80000000) * max)
  }
}

test.each([1, 2, 3, 4, 5, 6, 7, 8])(
  "formatting, writing and deleting at the same time makes nobody start over (random pick %i)",
  async (seed) => {
    const pick = seeded(seed)
    room.access.set("user:lia", "read")
    const tabs = await Promise.all(
      ["ana", "ana", "bruno", "lia"].map((p) => open(p)),
    )
    const writers = tabs.slice(0, 3)
    for (let i = 0; i < 150; i++) {
      writers[pick(3)]?.edit((doc) => {
        const text = lastText(doc)
        const at = pick(text.length + 1)
        const size = 1 + pick(Math.max(1, text.length - at))
        const what = pick(6)
        if (what < 3 || size > text.length - at) text.insert(at, "abc")
        else if (what === 3) text.delete(at, Math.min(size, 3))
        else
          text.format(at, size, {
            [pick(2) ? "bold" : "italic"]: pick(3) ? true : null,
          })
        if (!pick(30)) bodyOf(doc).push([block("paragraph", "next")])
      })
      if (!pick(3)) await pass(pick(8) * 5)
      if (!pick(4)) room.snapshot()
    }
    await Promise.all(writers.map((tab) => tab.saves()))
    room.snapshot()
    await pass(500)
    for (const tab of tabs) expectHealed(tab, 0)
  },
)
