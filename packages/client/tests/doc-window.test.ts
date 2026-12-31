import { MAX_EDIT_BYTES } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { FakeRoom, LATENCY, textOf } from "./doc-room.ts"
import {
  adding,
  block,
  erasing,
  lastText,
  pass,
  replacing,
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

/** Ana and Bruno in the same doc, with what the room already saved from each. */
async function pair(options?: TabOptions) {
  const [ana, bruno] = [await open("ana", options), await open("bruno")]
  for (const tab of [ana, bruno]) {
    tab.type(`${tab.person.slice(5)} `)
    await tab.saves()
  }
  await ana.sees("ana bruno")
  await pass(300)
  return [ana, bruno] as const
}

const everOffered = (tab: Tab) => tab.views.some((v) => v.unmerged.length > 0)

test("whoever becomes read-only does not get back what the room already saw", async () => {
  const [ana, bruno] = await pair()
  ana.type("in the room")
  await bruno.sees("in the room")
  expect(textOf(room.onDisk)).toBe("ana bruno ")
  room.grant("user:ana", "read")
  await until(() => ana.phase === "readonly:permission", "lock")
  await ana.saves()
  expect(textOf(room.onDisk)).toBe("ana bruno in the room")
  expect(ana.text).toBe(room.text)
  expect(everOffered(ana)).toBe(false)
})

test("what was still going to the room when the person became read-only becomes unmerged text", async () => {
  const [ana, bruno] = await pair()
  ana.type("in the room ")
  await bruno.sees("in the room")
  room.grant("user:ana", "read")
  ana.type("on the wire")
  await ana.offers("on the wire")
  expect(ana.view.unmerged[0]?.why).toBe("permission")
  await until(() => ana.phase === "readonly:permission", "lock")
  expect(ana.text).toBe("ana bruno in the room ")
  expect(room.text).toBe(ana.text)
})

test("a newer editor that enters midway does not give the old one back what the room already saw", async () => {
  const [ana] = await pair()
  const newer = await open("caio", { editor: 2 })
  ana.type("in the room")
  await newer.sees("in the room")
  newer.edit(adding(() => block("callout", "new block")))
  await until(() => ana.phase === "readonly:editor", "lock")
  await ana.saves()
  await ana.sees("new block")
  expect(textOf(room.onDisk)).toBe("ana bruno in the room\nnew block")
  expect(everOffered(ana)).toBe(false)
  expect(ana.wires).toHaveLength(1)
})

test("only what crossed with the newer editor becomes unmerged text of the old one", async () => {
  const [ana] = await pair()
  const newer = await open("caio", { editor: 2 })
  ana.type("in the room ")
  await newer.sees("in the room")
  newer.edit(adding(() => block("callout", "new block")))
  await pass(5)
  ana.type("on the wire")
  await ana.offers("on the wire")
  expect(ana.view.unmerged[0]?.why).toBe("editor")
  await until(() => ana.phase === "readonly:editor", "lock")
  expect(ana.text).toBe("ana bruno in the room \nnew block")
  expect(room.text).toBe(ana.text)
  expect(ana.wires).toHaveLength(1)
})

test("a colleague deletes a block with characters nobody saved yet, and that they had already seen", async () => {
  const [ana, bruno] = await pair()
  ana.type("in the room")
  await bruno.sees("in the room")
  bruno.edit(replacing("another title"))
  await ana.sees("another title")
  await Promise.all([ana.saves(), bruno.saves()])
  expect(textOf(room.onDisk)).toBe("another title")
  expect(everOffered(ana)).toBe(false)
})

test("a colleague deletes a block with characters they had not seen yet, but the room already had", async () => {
  const [ana, bruno] = await pair()
  bruno.wire.delay = 60
  ana.type("in the room")
  await until(() => room.text === "ana bruno in the room", "arrive")
  bruno.edit(replacing("another title"))
  await ana.sees("another title")
  await Promise.all([ana.saves(), bruno.saves()])
  // They reached the history before the block left.
  expect(room.log.at(-2)?.person).toBe("user:ana")
  expect(everOffered(ana)).toBe(false)
})

test("of the characters in a block a colleague deletes, only those on the wire become unmerged text", async () => {
  const [ana, bruno] = await pair()
  ana.type("in the room ")
  await bruno.sees("in the room")
  bruno.edit(replacing("another title"))
  await pass(5)
  ana.type("on the wire")
  await ana.offers("on the wire")
  expect(ana.view.unmerged[0]?.why).toBe("overwritten")
  await ana.saves()
  expect(ana.text).toBe("another title")
  expect(ana.wires).toHaveLength(1)
})

test("characters deleted by a colleague, which the room lost, do not vanish either", async () => {
  const [ana, bruno] = await pair()
  ana.type("in the room")
  await bruno.sees("in the room")
  room.crash()
  ana.goOffline()
  await bruno.enters()
  bruno.edit(replacing("another title"))
  await until(() => room.text === "another title", "replace")
  ana.goOnline()
  await ana.offers("in the room")
  await until(() => ana.text === "another title", "merge")
})

test("of a refused edit, only the edit becomes unmerged text, and not what the room already saw", async () => {
  const [ana, bruno] = await pair()
  ana.type("in the room ")
  await bruno.sees("in the room")
  room.refuse = () => "full"
  ana.type("refused")
  await ana.offers("refused")
  room.refuse = null
  await ana.enters()
  await ana.saves()
  expect(ana.text).toBe("ana bruno in the room ")
  expect(textOf(room.onDisk)).toBe(ana.text)
})

test("the same holds when the refused edit is the answer to a request from the room", async () => {
  const [ana, bruno] = await pair()
  ana.type("one ")
  await bruno.sees("one")
  room.doze()
  ana.type("two ")
  room.refuse = (update) => (update.byteLength > 200 ? "full" : null)
  ana.type("x".repeat(300))
  await until(() => ana.unmerged.length > 0, "offer")
  room.refuse = null
  await ana.enters()
  await ana.saves()
  const kept = ana.unmerged.join("")
  expect(kept).toContain("xxx")
  for (const word of ["one ", "two "])
    expect([kept, room.text].filter((t) => t.includes(word))).toHaveLength(1)
  expect(ana.text).toBe(room.text)
})

test("what a tab writes and soon deletes does not become unmerged text in the other", async () => {
  const [ana] = await pair()
  const two = await open("ana")
  ana.type("loud thinking")
  await two.sees("loud thinking")
  ana.edit(erasing(13))
  await until(() => two.text === "ana bruno ", "delete")
  await Promise.all([ana.saves(), two.saves()])
  expect([ana, two].some(everOffered)).toBe(false)
})

test("locking in the middle of a request from the room makes no unmerged text of what it accepted", async () => {
  const [ana, bruno] = await pair()
  bruno.type("from Bruno ")
  await ana.sees("from Bruno")
  room.doze()
  ana.edit((doc) => lastText(doc).insert(0, "[from Ana]"))
  await vi.advanceTimersByTimeAsync(LATENCY + 2)
  expect(room.text).toContain("[from Ana]")
  // Her answer to the request is still on the wire, and the room does not accept it now.
  room.setEditor(2)
  await until(() => ana.phase === "readonly:editor", "lock")
  await ana.saves()
  expect(textOf(room.onDisk)).toContain("[from Ana]")
  expect(everOffered(ana)).toBe(false)
})

test("a locked tab does not call unmerged what the other is still sending", async () => {
  const older = await open("ana", { editor: 1 })
  const newer = await open("ana", { editor: 2 })
  newer.edit(adding(() => block("callout", "one")))
  await until(() => older.phase === "readonly:editor", "lock")
  await older.saves()
  newer.type(" two")
  await older.sees("two")
  expect(older.view.save).toBe("saving")
  room.crash()
  await Promise.all([older.enters(), newer.enters()])
  await Promise.all([older.saves(), newer.saves()])
  expect(room.text).toContain("one two")
  expect(older.text).toBe(room.text)
  expect([older, newer].some(everOffered)).toBe(false)
})

test("what fit before an edit that is too big does not go into the unmerged text", async () => {
  const [ana, bruno] = await pair()
  ana.type("in the room ")
  await bruno.sees("in the room")
  ana.type("z".repeat(MAX_EDIT_BYTES))
  await until(() => ana.unmerged.length === 1, "offer")
  expect(ana.unmerged[0]).toMatch(/^z+$/)
  await ana.enters()
  await ana.saves()
  expect(textOf(room.onDisk)).toBe("ana bruno in the room ")
})
