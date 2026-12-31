import { afterEach, beforeEach, expect, test, vi } from "vitest"
import * as Y from "yjs"
import type { UnmergedBlock } from "../src/doc/index.ts"
import { copiesOf } from "./broken-disk.ts"
import { FakeRoom } from "./doc-room.ts"
import {
  adding,
  block,
  bodyOf,
  breaking,
  erasing,
  pass,
  replacing,
  setUp,
  Tab,
  type TabOptions,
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

const text = (
  value: string,
  marks?: UnmergedBlock["marks"],
): UnmergedBlock => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
})

/** The unmerged text of what someone does offline in a doc they lose. */
async function unmergedOf(
  before: (doc: Y.Doc) => void,
  works: ((doc: Y.Doc) => void)[],
  options?: TabOptions,
) {
  room.edit(before)
  const ana = await Tab.open(room, "ana", options)
  await pass(50)
  ana.goOffline()
  for (const work of works) ana.edit(work)
  room.access.set("user:ana", "not_found")
  ana.goOnline()
  await until(() => ana.phase === "closed:not_found", "leave")
  expect(ana.view.unmerged.length).toBeLessThan(2)
  return ana.view.unmerged[0]
}

const nothing = () => {}

test("a new block goes whole, with attributes and formatting", async () => {
  const piece = await unmergedOf(typing("of the page"), [
    adding(() => block("heading", "Title", { level: 2 })),
    adding(() => {
      const element = new Y.XmlElement("paragraph")
      const run = new Y.XmlText()
      run.insert(0, "read ")
      run.insert(5, "here", { bold: true, link: { href: "https://acme.com" } })
      run.insert(9, " now", { bold: null, link: null })
      element.insert(0, [run])
      return element
    }),
  ])
  expect(piece?.blocks).toEqual([
    { type: "heading", attrs: { level: 2 }, content: [text("Title")] },
    {
      type: "paragraph",
      content: [
        text("read "),
        text("here", [
          { type: "bold" },
          { type: "link", attrs: { href: "https://acme.com" } },
        ]),
        text(" now"),
      ],
    },
  ])
  expect(piece?.text).toBe("Title\nread here now")
})

test("of a block that already existed, only the person's text goes, with the block's type", async () => {
  const piece = await unmergedOf(
    (doc) => {
      bodyOf(doc).delete(0, 1)
      bodyOf(doc).push([block("heading", "[of the page]", { level: 3 })])
    },
    [typing(" from Ana")],
  )
  expect(piece?.blocks).toEqual([
    { type: "heading", attrs: { level: 3 }, content: [text(" from Ana")] },
  ])
  expect(piece?.text).toBe("from Ana")
})

test("the break between two texts stays in the same paragraph", async () => {
  const piece = await unmergedOf(nothing, [
    typing("one"),
    breaking,
    typing("another"),
  ])
  expect(piece?.blocks).toEqual([
    {
      type: "paragraph",
      content: [text("one"), { type: "hardBreak" }, text("another")],
    },
  ])
  expect(piece?.text).toBe("one\nanother")
})

test("blocks inside blocks keep their shape", async () => {
  const list = () => {
    const items = ["one", "two"].map((word) => {
      const item = new Y.XmlElement("listItem")
      item.insert(0, [block("paragraph", word)])
      return item
    })
    const element = new Y.XmlElement("bulletList")
    element.insert(0, items)
    return element
  }
  const piece = await unmergedOf(nothing, [adding(list)])
  const item = (word: string) => ({
    type: "listItem",
    content: [{ type: "paragraph", content: [text(word)] }],
  })
  expect(piece?.blocks).toEqual([
    { type: "bulletList", content: [item("one"), item("two")] },
  ])
  expect(piece?.text).toBe("one\ntwo")
})

test("an image counts as unmerged text only if the editor says so", async () => {
  const image = adding(() => block("image", "", { src: "/a.png" }))
  expect(await unmergedOf(nothing, [image])).toBeUndefined()
  room = new FakeRoom("wiki:acme:2")
  const piece = await unmergedOf(nothing, [image], { atoms: ["image"] })
  expect(piece?.blocks).toEqual([{ type: "image", attrs: { src: "/a.png" } }])
  expect(piece?.text).toBe("")
})

test("the formatting of a mark that repeats loses the hash in its name", async () => {
  const piece = await unmergedOf(nothing, [
    (doc) => {
      const body = bodyOf(doc).get(0) as Y.XmlElement
      const run = body.get(0) as Y.XmlText
      run.insert(0, "note", { "comment--Ab12Cd3=": { id: 7 } })
    },
  ])
  expect(piece?.blocks).toEqual([
    {
      type: "paragraph",
      content: [text("note", [{ type: "comment", attrs: { id: 7 } }])],
    },
  ])
})

test("the text around it does not go into the unmerged text", async () => {
  const piece = await unmergedOf(typing("before the end"), [
    (doc) => {
      const run = (bodyOf(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText
      run.insert(7, "MIDDLE ")
    },
    erasing(3),
  ])
  expect(piece?.text).toBe("MIDDLE")
  expect(piece?.blocks).toEqual([
    { type: "paragraph", content: [text("MIDDLE ")] },
  ])
})

test("unmerged text survives the tab and shows up in all of them", async () => {
  const one = await Tab.open(room, "ana")
  const two = await Tab.open(room, "ana")
  await pass(300)
  room.refuse = () => "shape"
  one.type("did not go in")
  await one.offers("did not go in")
  await two.offers("did not go in")
  expect(two.view.unmerged).toEqual(one.view.unmerged)
  one.close()
  two.crash()
  const again = new Tab(room, "ana", { api: false })
  await again.offers("did not go in")
  expect(again.view.unmerged[0]).toMatchObject({
    why: "shape",
    blocks: [{ type: "paragraph", content: [text("did not go in")] }],
  })
})

test("unmerged text goes away only when the room has everything in it", async () => {
  const one = await Tab.open(room, "ana")
  const two = await Tab.open(room, "ana")
  await pass(300)
  one.goOffline()
  two.goOffline()
  two.type("written in the second")
  await pass(100)
  // The first tab gives up on the document, and sets aside the second one's text too.
  one.type("x".repeat(3_100_000))
  one.goOnline()
  await until(() => one.view.unmerged.length === 1, "offer")
  expect(one.view.unmerged[0]?.text).toContain("written in the second")
  two.goOnline()
  await until(() => room.text.includes("written in the second"), "send")
  await pass(500)
  // The rest of the unmerged text is not in the document yet.
  expect(one.view.unmerged).toHaveLength(1)
})

test("unmerged text whose content the other tab sent goes away from both", async () => {
  const one = await Tab.open(room, "ana")
  const two = await Tab.open(room, "ana")
  await pass(300)
  one.goOffline()
  two.goOffline()
  two.type("only in the second")
  await pass(100)
  room.access.set("user:ana", "not_found")
  one.goOnline()
  await until(() => one.phase === "closed:not_found", "leave")
  await one.offers("only in the second")
  await two.offers("only in the second")
  room.access.set("user:ana", "write")
  two.goOnline()
  await until(() => room.text === "only in the second", "send")
  await two.offers()
  await one.offers()
})

test("unmerged text that continues an earlier one takes its place", async () => {
  const one = await Tab.open(room, "ana")
  const two = await Tab.open(room, "ana")
  await pass(300)
  one.goOffline()
  two.goOffline()
  two.type("only in the second")
  await pass(100)
  room.access.set("user:ana", "not_found")
  one.goOnline()
  await one.offers("only in the second")
  two.type(" and more")
  two.goOnline()
  await two.offers("only in the second and more")
  await one.offers("only in the second and more")
})

test("closing the tab in the middle of a restart still keeps the unmerged text", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(300)
  ana.goOffline()
  ana.type("almost lost")
  room.access.set("user:ana", "not_found")
  ana.goOnline()
  let closed = false
  ana.handle.subscribe(() => {
    if (closed || ana.isEditable) return
    closed = true
    ana.close()
  })
  await until(() => closed, "close midway")
  await pass(200)
  expect(await copiesOf(room)).toEqual([])
  const again = new Tab(room, "ana", { api: false })
  await again.offers("almost lost")
})

/** The browser saves no more unmerged text. */
function refuseUnmerged() {
  const { put } = IDBObjectStore.prototype
  const spy = vi.spyOn(IDBObjectStore.prototype, "put")
  spy.mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === "unmerged") throw new Error("quota")
    return put.apply(this, args)
  })
  return () => spy.mockRestore()
}

test("with the unmerged text off the disk, the copy stays, and the doc goes on without it", async () => {
  const ana = await Tab.open(room, "ana")
  ana.type("shared ")
  await ana.saves()
  await pass(300)
  const restore = refuseUnmerged()
  room.refuse = (update) =>
    new TextDecoder().decode(update).includes("will not fit") ? "full" : null
  ana.type("will not fit")
  await ana.offers("will not fit")
  await until(() => ana.phase === "live", "start over")
  expect(ana.view.hasCopy).toBe(false)
  expect(ana.text).toBe("shared ")
  expect(await copiesOf(room)).toHaveLength(1)
  ana.type("more")
  await until(() => room.text === "shared more", "save")
  // The room has the rest, and the unmerged text is still only in this tab.
  expect(ana.view.save).toBe("unsaved")
  expect(ana.opens).toBe(3)
  restore()
  ana.close()
  await pass(100)
  const again = await Tab.open(room, "ana")
  await until(() => again.text === "shared more", "start over")
  expect(again.unmerged).toEqual(["will not fit"])
  expect(again.view.hasCopy).toBe(true)
})

test("what was going into a block that someone deleted at that moment is offered", async () => {
  const [ana, bruno] = await Promise.all([
    Tab.open(room, "ana"),
    Tab.open(room, "bruno"),
  ])
  ana.type("already seen ")
  await bruno.sees("already seen")
  await pass(50)
  bruno.edit(replacing("another title"))
  await pass(5)
  ana.type("on the way")
  await ana.offers("on the way")
  expect(ana.view.unmerged[0]?.why).toBe("overwritten")
  await ana.saves()
  expect(ana.wires).toHaveLength(1)
  expect(room.text).toBe("another title")
  await pass(300)
  const again = await ana.reload()
  await again.enters()
  expect(again.unmerged).toEqual(["on the way"])
})

test("deleting what everyone already saw becomes nobody's unmerged text", async () => {
  const [ana, bruno] = await Promise.all([
    Tab.open(room, "ana"),
    Tab.open(room, "bruno"),
  ])
  ana.type("already seen")
  await ana.saves()
  await bruno.sees("already seen")
  bruno.edit(replacing("another title"))
  await ana.sees("another title")
  await pass(300)
  expect(ana.view.unmerged).toEqual([])
})

test("unmerged text whose block someone deleted does not go away", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(50)
  ana.goOffline()
  ana.type("idea")
  room.edit((doc) => {
    bodyOf(doc).delete(0, 1)
    bodyOf(doc).push([block("paragraph", "other")])
  })
  ana.goOnline()
  await ana.offers("idea")
  await ana.saves()
  ana.type(" and on")
  await ana.saves()
  await pass(500)
  expect(ana.unmerged).toEqual(["idea"])
})
