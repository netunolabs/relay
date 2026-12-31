import { packDoc } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { SaveStatus } from "../src/index.ts"
import { FakeRoom, textOf } from "./doc-room.ts"
import {
  answerSlowly,
  erasing,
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

/** What the screen said, without the repeats. */
const saysOf = (tab: Tab, from = 0): SaveStatus[] =>
  tab.views
    .slice(from)
    .map(({ save }) => save)
    .filter((save, i, all) => save !== all[i - 1])

const nudges = (tab: Tab) => tab.wire.frames("save").length

/** The page events, which Node does not have. */
function stubPage() {
  const works = new Map<string, Set<() => void>>()
  const of = (type: string) => {
    const set = works.get(type) ?? new Set()
    works.set(type, set)
    return set
  }
  vi.stubGlobal("addEventListener", (type: string, work: () => void) =>
    of(type).add(work),
  )
  vi.stubGlobal("removeEventListener", (type: string, work: () => void) =>
    of(type).delete(work),
  )
  return (type: string) => {
    for (const work of [...of(type)]) work()
  }
}

test("it is saved only when the room saved it, not when the others already see it", async () => {
  const [ana, bruno] = [await open("ana"), await open("bruno")]
  const onDisk: string[] = []
  ana.handle.subscribe(() => {
    if (ana.view.save === "saved") onDisk.push(textOf(room.onDisk))
  })
  ana.type("hi")
  await ana.saves()
  onDisk.length = 0
  ana.type(" all")
  await bruno.sees("hi all")
  await pass(1_500)
  expect(room.text).toBe("hi all")
  expect(textOf(room.onDisk)).toBe("hi")
  expect(ana.view.save).toBe("saving")
  await ana.saves()
  expect(new Set(onDisk)).toEqual(new Set(["hi all"]))
  expect(room.log.map(({ person }) => person)).toEqual([
    "system:realtime",
    "user:ana",
    "user:ana",
  ])
})

test.each([
  ["writing", typing(" after"), "before after"],
  ["deleting", erasing(2), "befo"],
])(
  "a notice with nothing new, and a repeated one, do not count anything as saved while %s",
  async (_, work, text) => {
    const ana = await open("ana")
    ana.type("before")
    await ana.saves()
    const { last } = [...room.lines.values()][0] ?? { last: 0 }
    ana.edit(work)
    await pass(30)
    for (const n of [0, last, last]) ana.wire.say(packDoc("saved", n))
    await pass(1_500)
    expect(ana.view.save).toBe("saving")
    await ana.saves()
    expect(textOf(room.onDisk)).toBe(text)
  },
)

test("whoever types without a pause sees a single change, also in the other tab", async () => {
  const [ana, two, bruno] = [
    await open("ana"),
    await open("ana"),
    await open("bruno"),
  ]
  // Longer than the moment the screen waits with no change.
  await pass(3_000)
  const from = [ana, two, bruno].map((tab) => tab.views.length - 1)
  for (let i = 0; i < 60; i++) {
    ana.type("a")
    if (i % 3 === 0) bruno.type("b")
    await pass(150)
  }
  expect(room.log.length).toBeGreaterThan(5)
  await Promise.all([ana, two, bruno].map((tab) => tab.saves()))
  for (const [i, tab] of [ana, two, bruno].entries())
    expect(saysOf(tab, from[i])).toEqual(["saved", "saving", "saved"])
})

test("whoever types slowly does not see the notice blink either", async () => {
  const ana = await open("ana")
  await pass(3_000)
  const from = ana.views.length - 1
  for (let i = 0; i < 8; i++) {
    ana.type("a")
    await pass(1_300)
  }
  // Between the characters, the room did get to save everything.
  expect(room.log.length).toBeGreaterThan(3)
  await ana.saves()
  expect(saysOf(ana, from)).toEqual(["saved", "saving", "saved"])
})

test("the person's other tab also waits for the room to save", async () => {
  const [ana, two, bruno] = [
    await open("ana"),
    await open("ana"),
    await open("bruno"),
  ]
  await pass(3_000)
  ana.type("from here")
  await two.sees("from here")
  await bruno.sees("from here")
  expect(two.view.save).toBe("saving")
  // What belongs to a colleague is not unsaved here.
  expect(bruno.view.save).toBe("saved")
  await two.saves()
  expect(textOf(room.onDisk)).toBe("from here")
  expect(two.wire.messages("edit")).toEqual([])
})

test("a delete also waits for the room to save", async () => {
  const ana = await open("ana")
  ana.type("stay always")
  await ana.saves()
  ana.edit(erasing(7))
  await until(() => room.text === "stay", "delete")
  await pass(1_200)
  expect(ana.view.save).toBe("saving")
  room.crash()
  await ana.enters()
  await ana.saves()
  expect(textOf(room.onDisk)).toBe("stay")
})

test("when the room is late, the tab asks it to save, once every 5 s", async () => {
  const ana = await open("ana")
  room.syncMs = 600_000
  ana.type("first")
  await ana.saves()
  expect(nudges(ana)).toBe(0)
  ana.type(" and another")
  await pass(4_900)
  expect(nudges(ana)).toBe(0)
  await pass(200)
  expect(nudges(ana)).toBe(1)
  await ana.saves()
  await pass(20_000)
  expect(nudges(ana)).toBe(1)
})

test("whoever changed nothing does not ask for a save", async () => {
  room.access.set("user:bruno", "read")
  const [ana, two, bruno] = [
    await open("ana"),
    await open("ana"),
    await open("bruno"),
  ]
  room.syncMs = 7_000
  ana.type("first")
  await ana.saves()
  ana.type(" and another")
  await pass(8_000)
  expect([ana, two, bruno].map(nudges)).toEqual([1, 0, 0])
})

test.each(["pagehide", "visibilitychange"])(
  "a tab that leaves (%s) sends what is missing and asks for a save",
  async (sign) => {
    const fire = stubPage()
    const ana = await open("ana")
    ana.type("first")
    await ana.saves()
    fire(sign)
    expect(nudges(ana)).toBe(0)
    room.syncMs = 600_000
    ana.type(" and")
    ana.type(" the last")
    fire(sign)
    expect(ana.wire.sent.at(-1)).toBe('{"t":"save"}')
    await pass(20)
    expect(textOf(room.onDisk)).toBe("first and the last")
  },
)

test("a tab that leaves before the room answers asks for nothing", async () => {
  const fire = stubPage()
  const before = await open("ana")
  before.goOffline()
  before.type("offline")
  await before.stores()
  before.close()
  await pass(50)
  answerSlowly()
  const ana = new Tab(room, "ana")
  await until(() => ana.wires.length === 1 && ana.wire.readyState, "connect")
  fire("pagehide")
  expect(nudges(ana)).toBe(0)
  await ana.enters()
  await ana.saves()
  expect(textOf(room.onDisk)).toBe("offline")
})

test("closing the doc with something the room has not saved yet loses nothing", async () => {
  const [ana, bruno] = [await open("ana"), await open("bruno")]
  ana.type("first")
  await ana.saves()
  ana.type(" and the last")
  await bruno.sees("and the last")
  ana.close()
  await pass(50)
  expect(textOf(room.onDisk)).toBe("first and the last")
})

test("a tab that closes as the room crashes leaves the text in the copy", async () => {
  const ana = await open("ana")
  ana.type("first")
  await ana.saves()
  ana.type(" and the last")
  await pass(100)
  room.crash()
  ana.close()
  expect(room.text).toBe("first")
  await pass(300)
  const again = await open("ana")
  await again.saves()
  expect(room.text).toBe("first and the last")
  expect(again.unmerged).toEqual([])
})
