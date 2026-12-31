import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { writeGuard } from "../src/doc/guard.ts"
import { FakeRoom } from "./doc-room.ts"
import {
  adding,
  block,
  bodyOf,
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

const SYNC = { key: "y-sync$" }
const replace = (size: number, from = 4, to = 4, leaves: boolean[] = []) => ({
  from,
  to,
  slice: {
    size,
    content: {
      descendants: (visit: (node: { isLeaf: boolean }) => void) =>
        leaves.forEach((isLeaf) => {
          visit({ isLeaf })
        }),
    },
  },
})
const MARK = { mark: { type: "bold" } }

const change = (steps: unknown[], meta?: unknown) => ({
  docChanged: steps.length > 0,
  steps,
  getMeta: (key: never) => ((key as unknown) === SYNC ? meta : undefined),
})

describe("the editor lock", () => {
  const passes = (
    text: { write: boolean; blocked?: "full" | "day" },
    ...tr: Parameters<typeof change>
  ) => {
    const writer = { canWrite: () => text.write, blocked: text.blocked ?? null }
    return writeGuard(writer, SYNC).filterTransaction(change(...tr))
  }

  test("lets a writer do everything", () => {
    expect(passes({ write: true }, [replace(3), MARK])).toBe(true)
  })

  test("lets a read-only person select, and change nothing", () => {
    expect(passes({ write: false }, [replace(3)])).toBe(false)
    expect(passes({ write: false }, [replace(0)])).toBe(false)
    expect(passes({ write: false }, [])).toBe(true)
  })

  test("always lets through what comes from the room", () => {
    const remote = { isChangeOrigin: true }
    expect(passes({ write: false }, [replace(3)], remote)).toBe(true)
    const full = { write: true, blocked: "full" } as const
    expect(passes(full, [replace(3)], remote)).toBe(true)
  })

  test("in a full doc, lets through only a delete", () => {
    const full = { write: true, blocked: "full" } as const
    expect(passes(full, [replace(0)])).toBe(true)
    expect(passes(full, [replace(0), replace(1)])).toBe(false)
    expect(passes(full, [MARK])).toBe(false)
  })

  test("in a full doc, lets everything be deleted, and nothing else", () => {
    const full = { write: true, blocked: "full" } as const
    const [block, text] = [false, true]
    // The steps ProseMirror makes in a text of 31 positions.
    const steps: [what: string, passes: boolean, step: unknown][] = [
      ["everything", true, replace(2, 0, 31, [block])],
      [
        "everything, replaced with a character",
        false,
        replace(3, 0, 31, [block, text]),
      ],
      ["a line break", false, replace(2, 4, 4, [block, block])],
      [
        "from the paragraph to the list",
        true,
        { ...replace(1, 3, 26, [block]), gapFrom: 22, gapTo: 25 },
      ],
      [
        "turn into a heading",
        false,
        { ...replace(2, 0, 9, [block]), gapFrom: 1, gapTo: 8 },
      ],
      [
        "turn into a quote",
        false,
        { ...replace(2, 0, 9, [block]), gapFrom: 0, gapTo: 9 },
      ],
    ]
    for (const [what, want, step] of steps)
      expect(passes(full, [step]), what).toBe(want)
  })
})

test("the session tells the lock what the room said, without waiting for the screen", async () => {
  const ana = await Tab.open(room, "ana")
  const guard = writeGuard(ana.session, SYNC)
  const insert = change([replace(1)])
  const { status } = ana.view
  expect(guard.filterTransaction(insert)).toBe(true)
  room.setBlocked("full")
  await until(() => ana.view.blocked === "full", "fill up")
  expect(ana.isEditable).toBe(true)
  expect(ana.view.status).toBe(status)
  expect(guard.filterTransaction(insert)).toBe(false)
  expect(guard.filterTransaction(change([replace(0)]))).toBe(true)
  ana.edit(typing("x"))
  await ana.saves()
  room.setBlocked(null)
  await until(() => ana.view.blocked === null, "make space")
  expect(guard.filterTransaction(insert)).toBe(true)
  room.refuse = () => "full"
  ana.type("y")
  await until(() => !ana.isEditable, "lock")
  expect(guard.filterTransaction(insert)).toBe(false)
})

test("a newer editor in the doc locks the old one at once", async () => {
  const ana = await Tab.open(room, "ana", { editor: 1 })
  const bruno = await Tab.open(room, "bruno", { editor: 2 })
  ana.type("before ")
  await bruno.sees("before")
  bruno.edit(adding(() => block("callout", "new block")))
  await until(() => ana.phase === "readonly:editor", "lock")
  await ana.sees("new block")
  expect(ana.view.unmerged).toEqual([])
  expect(ana.wires).toHaveLength(1)
})

test("what the old editor did not get to send becomes unmerged text", async () => {
  const ana = await Tab.open(room, "ana", { editor: 1 })
  ana.type("shared ")
  await ana.saves()
  await pass(50)
  ana.goOffline()
  ana.type("from the old one")
  room.setEditor(2)
  ana.goOnline()
  await ana.offers("from the old one")
  expect(ana.view.unmerged[0]?.why).toBe("editor")
  await until(() => ana.phase === "readonly:editor", "lock")
  expect(ana.text).toBe("shared ")
})

test("a copy written by a newer editor opens locked, and nothing leaves it", async () => {
  const newer = await Tab.open(room, "ana", { editor: 2 })
  newer.edit(adding(() => block("callout", "new block")))
  await newer.saves()
  const older = await newer.reload({ editor: 1, api: false })
  await older.sees("new block")
  expect(older.isEditable).toBe(false)

  // An editor deletes by itself a block it does not know, and the lock does not see it.
  older.sneak((doc) => {
    const body = bodyOf(doc)
    body.delete(body.length - 1, 1)
  })
  older.api = true
  await until(() => older.phase === "readonly:editor", "enter")
  older.wire.cut()
  await until(() => older.wires.length === 2, "come back")
  await until(() => older.phase === "readonly:editor", "enter again")
  await pass(500)
  expect(older.wires).toHaveLength(2)
  for (const wire of older.wires) expect(wire.messages("edit")).toEqual([])
  expect(room.text).toContain("new block")

  const again = await older.reload({ editor: 2, api: false })
  await again.sees("new block")
  expect(again.isEditable).toBe(true)
})

test("the old editor does not send what the new one left to send", async () => {
  const newer = await Tab.open(room, "ana", { editor: 2 })
  await pass(300)
  newer.goOffline()
  newer.edit(adding(() => block("callout", "new block")))
  await pass(50)
  newer.crash()
  const older = new Tab(room, "ana", { editor: 1 })
  await older.offers("new block")
  expect(older.view.unmerged[0]).toMatchObject({
    why: "editor",
    blocks: [{ type: "callout" }],
  })
  await until(() => older.phase === "live", "start over")
  older.type("from the old one")
  await older.saves()
  expect(room.text).toBe("from the old one")
})

test("unlocked after changing things by itself, the editor starts over from the room", async () => {
  const ana = await Tab.open(room, "ana", { editor: 1 })
  ana.type("text of the page")
  await ana.saves()
  room.setEditor(2)
  await until(() => ana.phase === "readonly:editor", "lock")
  ana.sneak(erasing(6))
  ana.sneak(typing("NOT"))
  room.setEditor(1)
  await until(() => ana.phase === "live" && ana.opens === 3, "start over")
  await ana.sees("text of the page")
  expect(ana.wires).toHaveLength(1)
  expect(ana.view.unmerged).toEqual([])
  ana.type(" and on")
  await ana.saves()
  expect(room.text).toBe("text of the page and on")
})

test("unlocked without having changed anything, it goes on with the same document", async () => {
  const ana = await Tab.open(room, "ana", { editor: 1 })
  room.setEditor(2)
  await until(() => ana.phase === "readonly:editor", "lock")
  room.setEditor(1)
  await until(() => ana.phase === "live", "unlock")
  ana.type("more")
  await ana.saves()
  expect(ana.opens).toBe(1)
  expect(room.text).toBe("more")
})
