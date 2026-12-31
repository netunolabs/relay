import { afterEach, beforeEach, expect, test, vi } from "vitest"
import * as Y from "yjs"
import { breakCopies, onlyTheFirst } from "./broken-disk.ts"
import { FakeRoom, FIELD } from "./doc-room.ts"
import { bodyOf, pass, setUp, Tab, tearDown, typing, until } from "./doc-tab.ts"

await vi.hoisted(() => import("./one-clock.ts"))

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(tearDown)

const awarenessOf = (tab: Tab, field = FIELD) => {
  const { provider } = tab.view
  if (!provider) throw new Error("no provider")
  return provider.awareness(field)
}

/** What the editor's cursor plugin does: the position of a character of the first block. */
function point(tab: Tab, index: number, field = FIELD) {
  const first = bodyOf(tab.doc, field).get(0) as Y.XmlElement
  const at = Y.createRelativePositionFromTypeIndex(
    first.get(0) as Y.XmlText,
    index,
  )
  const awareness = awarenessOf(tab, field)
  awareness.setLocalStateField("cursor", { anchor: at, head: at })
  return JSON.parse(JSON.stringify(at)) as object
}

/** What it does when the person leaves the editor. */
const blur = (tab: Tab, field = FIELD) =>
  awarenessOf(tab, field).setLocalStateField("cursor", null)

const othersOf = (tab: Tab, field?: string) => {
  const { states, doc } = awarenessOf(tab, field)
  return [...states].filter(([key]) => key !== doc.clientID).map(([, s]) => s)
}

const cursorIn = (tab: Tab, field?: string) => othersOf(tab, field)[0]?.cursor

/** Each cursor this connection published, in order. */
const cursorsOf = (tab: Tab) =>
  tab.wire
    .frames("here")
    .filter((frame) => "kit" in frame)
    .map(({ kit }) => (kit as { cursor: object | null } | null)?.cursor ?? null)

const pair = () => Promise.all([Tab.open(room, "ana"), Tab.open(room, "bruno")])

test("each one sees the other's cursor, with the name the room gives", async () => {
  const ana = await Tab.open(room, "ana")
  ana.type("some text")
  await ana.saves()
  const bruno = await Tab.open(room, "bruno")
  awarenessOf(ana).setLocalStateField("user", {
    name: "other",
    color: "#a1b2c3",
  })
  const at = point(ana, 2)
  await until(() => cursorIn(bruno), "see the cursor")
  expect(othersOf(bruno)).toEqual([
    {
      user: { id: "user:ana", name: "ana", color: "#a1b2c3" },
      cursor: {
        anchor: { ...at, type: expect.anything() },
        head: expect.anything(),
      },
    },
  ])
  expect(JSON.stringify(othersOf(ana))).not.toContain('"ana"')

  ana.close()
  await until(() => othersOf(bruno).length === 0, "leave")
})

test("the cursor goes out only after the edit it points at", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(200)
  ana.goOffline()
  ana.type("offline")
  point(ana, 4)
  await pass(500)
  ana.goOnline()
  await until(() => cursorsOf(ana).length > 0, "send the cursor")
  const { sent } = ana.wire
  const all = sent.indexOf(sent.find((f) => f instanceof Uint8Array) ?? "")
  const cursor = sent.findIndex((f) => String(f).includes('"kit"'))
  expect(all).toBeGreaterThanOrEqual(0)
  expect(all).toBeLessThan(cursor)
  expect(cursorsOf(ana)[0]).toMatchObject({
    field: FIELD,
    anchor: { item: { client: ana.doc.clientID } },
  })
})

test("online, the edit that moves the cursor also goes before it", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(200)
  for (let i = 0; i < 5; i++) {
    const from = ana.wire.sent.length
    ana.type("abc")
    // The cursor is inside what was just written.
    point(ana, i * 3 + 1)
    await pass(200)
    const now = ana.wire.sent.slice(from)
    expect(now.map((f) => typeof f)).toEqual(["object", "string"])
  }
})

test("a cursor in text that cannot go out never reaches the room", async () => {
  room.edit(typing("the doc"))
  room.setEditor(2)
  const ana = await Tab.open(room, "ana", { editor: 1 })
  expect(ana.phase).toBe("readonly:editor")
  ana.sneak(typing("NOT"))
  point(ana, 8)
  await pass(500)
  expect(cursorsOf(ana)).toEqual([])
  point(ana, 2)
  await until(() => cursorsOf(ana).length === 1, "send the one in the room doc")
})

test("neither the tab's clientID nor a heartbeat goes to the room", async () => {
  const ana = await Tab.open(room, "ana")
  awarenessOf(ana).setLocalStateField("user", { name: "ana", color: "#a1b2c3" })
  await pass(200)
  const { length } = ana.wire.sent
  await pass(40_000)
  const said = JSON.stringify(ana.wire.frames())
  expect(said).not.toContain(String(ana.doc.clientID))
  expect(ana.wire.sent).toHaveLength(length)
})

test("a person who stays still does not leave the others' screen", async () => {
  const [ana, bruno] = await pair()
  const heard = vi.fn()
  awarenessOf(ana).on("update", heard)
  await until(() => othersOf(ana).length === 1, "see the other")
  heard.mockClear()
  await pass(60_000)
  expect(othersOf(ana)).toHaveLength(1)
  expect(heard).not.toHaveBeenCalled()
  expect(bruno.wires).toHaveLength(1)
})

test("moving the cursor without a pause sends only the last one each time", async () => {
  const ana = await Tab.open(room, "ana")
  ana.type("0123456789".repeat(10))
  await ana.saves()
  await pass(200)
  let last = {}
  for (let i = 0; i < 100; i++) {
    last = point(ana, i)
    await pass(5)
  }
  await pass(200)
  expect(cursorsOf(ana).length).toBeGreaterThan(2)
  expect(cursorsOf(ana).length).toBeLessThan(10)
  expect(cursorsOf(ana).at(-1)).toMatchObject({ anchor: last })
})

test("holding a key down stays far from the room's limit", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(200)
  const before = ana.wire.sent.length
  for (let i = 0; i < 300; i++) {
    ana.type("k")
    point(ana, i)
    await pass(35)
  }
  await ana.saves()
  expect(room.text).toBe("k".repeat(300))
  expect((ana.wire.sent.length - before) / 10.5).toBeLessThan(50)
  expect(ana.wires).toHaveLength(1)
})

test("back from a drop, the cursor goes again", async () => {
  const [ana, bruno] = await pair()
  ana.type("hello")
  await ana.saves()
  const at = point(ana, 3)
  await until(() => cursorIn(bruno), "see the cursor")
  ana.wire.cut()
  await until(() => othersOf(bruno).length === 0, "leave")
  await ana.enters()
  await until(() => cursorIn(bruno), "see the cursor again")
  expect(cursorIn(bruno)).toMatchObject({ anchor: at })
  expect(cursorsOf(ana)).toHaveLength(1)
})

test("the cursor of one field does not show up in the other", async () => {
  const fields = [FIELD, "title"]
  const ana = await Tab.open(room, "ana", { fields })
  const bruno = await Tab.open(room, "bruno", { fields })
  ana.type("in the body")
  ana.type("in the title", "title")
  await ana.saves()
  point(ana, 2)
  await until(() => cursorIn(bruno), "see the cursor")
  expect(othersOf(bruno, "title")).toEqual([
    { user: { id: "user:ana", name: "ana" }, cursor: null },
  ])
})

test.each<[string, (tab: Tab) => void]>([
  [
    "leaves one before entering the other",
    (tab) => {
      blur(tab)
      point(tab, 1, "title")
    },
  ],
  [
    "enters the other before leaving the first",
    (tab) => {
      point(tab, 1, "title")
      blur(tab)
    },
  ],
])("a person who %s takes along the tab's only cursor", async (_, moves) => {
  const fields = [FIELD, "title"]
  const ana = await Tab.open(room, "ana", { fields })
  const bruno = await Tab.open(room, "bruno", { fields })
  ana.type("in the body")
  ana.type("in the title", "title")
  await ana.saves()
  point(ana, 2)
  await until(() => cursorIn(bruno), "see the cursor")
  moves(ana)
  await until(() => cursorIn(bruno, "title"), "see it in the other field")
  expect(cursorIn(bruno)).toBeNull()
  blur(ana)
  await pass(300)
  expect(cursorIn(bruno, "title")).not.toBeNull()
  blur(ana, "title")
  await until(() => cursorIn(bruno, "title") === null, "leave the editor")
})

test("closing the doc removes the cursor at once, without leaving the room", async () => {
  const [ana, bruno] = await pair()
  ana.client.room(room.name).subscribe(() => {})
  ana.type("hello")
  await ana.saves()
  point(ana, 3)
  await until(() => cursorIn(bruno), "see the cursor")
  ana.handle.close()
  const last = ana.wire.frames().slice(-2)
  expect(last.map(({ t }) => t)).toEqual(["here", "close"])
  await pass(20)
  expect(cursorIn(bruno)).toBeNull()
  expect(othersOf(bruno)).toHaveLength(1)
})

test("a restart removes the cursor, which points at text that is gone", async () => {
  const [ana, bruno] = await pair()
  ana.type("hello ")
  await ana.saves()
  point(ana, 3)
  await until(() => cursorIn(bruno), "see the cursor")
  room.refuse = () => "shape"
  ana.type("refused")
  await until(() => cursorIn(bruno) === null, "remove the cursor")
  room.refuse = null
  await ana.enters()
  await pass(300)
  expect(cursorIn(bruno)).toBeNull()
  point(ana, 2)
  await until(() => cursorIn(bruno), "see the one of the new document")
  expect(ana.wires).toHaveLength(1)
})

test("the document that left does not delete the cursor of the one that came after", async () => {
  const [ana, bruno] = await pair()
  ana.client.room(room.name).subscribe(() => {})
  ana.type("hello")
  await ana.saves()
  point(ana, 3)
  await until(() => cursorIn(bruno), "see the cursor")
  ana.handle.close()
  ana.handle.subscribe(() => {})
  await until(() => ana.view.doc, "open again")
  point(ana, 1)
  await until(() => cursorIn(bruno), "see the cursor")
  await pass(500)
  expect(cursorIn(bruno)).not.toBeNull()
})

test("a copy that opened too late does not delete the cursor of the next one", async () => {
  const bruno = await Tab.open(room, "bruno")
  bruno.type("some text")
  await bruno.saves()
  const strikes = onlyTheFirst("readonly")
  breakCopies(room, "late", { strikes, lateMs: 2_500 })
  const ana = new Tab(room, "ana")
  await pass(100)
  ana.handle.close()
  ana.handle.subscribe(() => {})
  await ana.enters()
  point(ana, 2)
  await until(() => cursorIn(bruno), "see the cursor")
  await pass(3_000)
  expect(cursorIn(bruno)).not.toBeNull()
})

test("with the doc down the cursor goes away, and comes back with it", async () => {
  const [ana, bruno] = await pair()
  ana.type("hello")
  await ana.saves()
  const here = point(ana, 3)
  await until(() => cursorIn(bruno), "see the cursor")
  room.shut("unavailable")
  await until(() => cursorIn(bruno) === null, "remove the cursor")
  // She is still in the room and writes in the copy: nobody can see where.
  ana.type(" again")
  point(ana, 8)
  await pass(300)
  expect(othersOf(bruno)).toHaveLength(1)
  expect(cursorIn(bruno)).toBeNull()
  point(ana, 3)
  room.shutting = null
  await Promise.all([ana.enters(), bruno.enters()])
  await until(() => cursorIn(bruno), "see the cursor again")
  expect(cursorIn(bruno)).toMatchObject({ anchor: here })
  expect(ana.wires).toHaveLength(1)
})

const at = { type: null, tname: FIELD, item: null, assoc: 0 }
const elsewhere = { ...at, tname: "x" }

test.each<[string, unknown]>([
  ["loose text", "here"],
  ["without one of its ends", { field: FIELD, anchor: at }],
  ["without the field", { anchor: at, head: at }],
  ["with a field that is not a name", { field: 3, anchor: at, head: at }],
  [
    "with a broken id",
    { field: FIELD, anchor: { item: { client: "x", clock: 1 } }, head: 3 },
  ],
  ["in another root", { field: FIELD, anchor: elsewhere, head: elsewhere }],
])("a malformed cursor (%s) does not reach the editor", async (_, cursor) => {
  const [ana, bruno] = await pair()
  bruno.wire.send(JSON.stringify({ t: "here", kit: { cursor } }))
  await pass(100)
  expect(othersOf(ana)).toEqual([
    { user: { id: "user:bruno", name: "bruno" }, cursor: null },
  ])
})

const saying = (cursor: object) =>
  JSON.stringify({ t: "here", kit: { cursor } })

test("a color that is not a color does not reach the editor", async () => {
  const [ana, bruno] = await pair()
  const color = "red;background:url(x)"
  bruno.wire.send(saying({ field: FIELD, anchor: at, head: at, color }))
  await until(() => cursorIn(ana), "see the cursor")
  expect(othersOf(ana)[0]?.user).toEqual({ id: "user:bruno", name: "bruno" })
})

test("it notifies the editor only when something changed, and with who changed", async () => {
  const [ana, bruno] = await pair()
  await pass(100)
  const heard = vi.fn()
  awarenessOf(ana).on("change", heard)
  const say = () =>
    bruno.wire.send(saying({ field: FIELD, anchor: at, head: at }))
  say()
  say()
  await pass(100)
  expect(heard).toHaveBeenCalledTimes(1)
  const [change] = heard.mock.lastCall ?? []
  expect(change).toMatchObject({ added: [], removed: [] })
  expect(change.updated).toHaveLength(1)
  expect(change.updated[0]).toBeGreaterThan(2 ** 32 - 1)
})
