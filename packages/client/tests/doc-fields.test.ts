import { readDoc } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test } from "vitest"
import type * as Y from "yjs"
import { FakeRoom, FIELD, type Wire } from "./doc-room.ts"
import {
  adding,
  answerSlowly,
  block,
  bodyOf,
  pass,
  setUp,
  Tab,
  type TabOptions,
  tearDown,
  typing,
  until,
} from "./doc-tab.ts"

const TITLE = "title"
const BOTH = { fields: [FIELD, TITLE] }

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(tearDown)

const open = (person: string, options: TabOptions = BOTH) =>
  Tab.open(room, person, options)

/** What the tab sent about the doc, in order. */
const sentBy = ({ sent }: Wire) =>
  sent.flatMap((frame) => {
    if (typeof frame !== "string") return readDoc(frame)?.t ?? []
    const { t, field } = JSON.parse(frame) as { t: string; field?: string }
    return t === "field" ? [`field ${field}`] : []
  })

const fieldsAsked = (tab: Tab) =>
  tab.wires.flatMap((wire) => wire.frames("field").map(({ field }) => field))

const LOCKED = { isReady: false, isEditable: false, isRefused: false }
const FREE = { isReady: true, isEditable: true, isRefused: false }

test("leaving a field twice counts only once", async () => {
  const ana = await open("ana", { fields: [FIELD] })
  const leave = ana.session.watchField(TITLE)
  ana.session.watchField(TITLE)
  leave()
  leave()
  expect([...ana.view.fields.keys()]).toContain(TITLE)
})

test("typing in one field does not touch the other, in any tab", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  let touched = 0
  for (const { doc } of [ana, bruno])
    bodyOf(doc, TITLE).observeDeep(() => touched++)
  ana.type("in the body")
  await bruno.sees("in the body")
  await ana.saves()
  expect(touched).toBe(0)
  bruno.type("in the title", TITLE)
  await ana.sees("in the title", TITLE)
  await bruno.saves()
  for (const tab of [ana, bruno]) {
    expect(tab.text).toBe("in the body")
    expect(tab.textIn(TITLE)).toBe("in the title")
  }
  expect(room.text).toBe("in the body")
  expect(room.textIn(TITLE)).toBe("in the title")
})

test("the two fields use one connection, one request and one copy", async () => {
  const ana = await open("ana")
  expect([ana.asked, ana.wires.length, ana.opens]).toEqual([1, 1, 1])
  ana.goOffline()
  ana.type("offline body")
  ana.type("offline title", TITLE)
  await ana.stores()
  const again = await ana.reload({ online: false })
  await until(() => again.isReady, "open from the copy")
  expect(again.text).toBe("offline body")
  expect(again.textIn(TITLE)).toBe("offline title")
  again.goOnline()
  await again.enters()
  await again.saves()
  expect(room.text).toBe("offline body")
  expect(room.textIn(TITLE)).toBe("offline title")
})

test("each field yields its own unmerged text", async () => {
  const ana = await open("ana")
  ana.goOffline()
  ana.type("from the body")
  ana.type("from the title", TITLE)
  await ana.stores()
  room.rebuild()
  ana.goOnline()
  await until(() => ana.unmerged.length === 2, "offer both")
  await ana.enters()
  const unmerged = ana.view.unmerged.map(({ field, text, why }) => ({
    ...{ field, text, why },
  }))
  expect(unmerged).toHaveLength(2)
  expect(unmerged).toContainEqual({
    ...{ field: FIELD, text: "from the body", why: "rebuilt" },
  })
  expect(unmerged).toContainEqual({
    ...{ field: TITLE, text: "from the title", why: "rebuilt" },
  })
  expect(ana.issues).toContainEqual({
    ...{ source: "unmerged", field: TITLE, code: "rebuilt" },
  })
  expect(ana.text).toBe("")
  expect(ana.textIn(TITLE)).toBe("")
})

test("unmerged text goes away when its field reaches the room, and the other's stays", async () => {
  const [ana, other] = [await open("ana"), await open("ana")]
  await pass(300)
  for (const tab of [ana, other]) tab.goOffline()
  ana.type("from the body")
  await ana.stores()
  other.type("from the title", TITLE)
  await other.stores()
  room.refuse = () => "full"
  ana.goOnline()
  await until(() => ana.unmerged.length > 0, "offer")
  room.refuse = null
  await ana.enters()
  other.goOnline()
  await other.enters()
  await other.saves()
  await until(() => room.textIn(TITLE) === "from the title", "send the title")
  await pass(500)
  for (const tab of [ana, other])
    expect(tab.view.unmerged.map(({ field, text }) => [field, text])).toEqual([
      [FIELD, "from the body"],
    ])
})

test("the sum covers every field", async () => {
  const ana = await open("ana")
  ana.type("body")
  ana.type("title", TITLE)
  await ana.saves()
  room.snapshot()
  await pass(200)
  expect(ana.opens).toBe(1)

  // One more character in this tab's title, which is nobody's edit.
  const { doc, provider } = ana.view
  const stray = [...(doc as Y.Doc).getXmlFragment(TITLE).toArray()][0]
  expect(stray).toBeDefined()
  doc?.transact(() => typing("!", TITLE)(doc), provider)
  expect([ana.text, ana.textIn(TITLE)]).toEqual(["body", "title!"])
  // Starting over only helps a document that changed since it came from the room.
  room.snapshot()
  await until(() => ana.opens === 2, "start over")
  await ana.enters()
  expect([ana.text, ana.textIn(TITLE)]).toEqual(["body", "title"])
  expect(ana.view.unmerged).toEqual([])
})

test("nothing typed goes in before the field starts", async () => {
  answerSlowly()
  const ana = new Tab(room, "ana", BOTH)
  expect(ana.field()).toEqual(LOCKED)
  const born = new Set<string>()
  for (let i = 0; i < 400 && born.size < 2; i++) {
    await pass(5)
    for (const field of BOTH.fields) {
      const { isEditable } = ana.field(field)
      const isBorn = !!ana.view.doc && bodyOf(ana.view.doc, field).length > 0
      expect(isEditable).toBe(isBorn && ana.view.status.phase === "live")
      if (isEditable) born.add(field)
      else
        expect(ana.edit((doc) => typing("early", field)(doc), field)).toBe(
          false,
        )
    }
  }
  expect(born.size).toBe(2)
  expect(ana.field(TITLE)).toEqual(FREE)
  // An editor that does not see the lock changes only the screen: none of this goes to the room.
  expect(room.log.every(({ person }) => person === "system:realtime")).toBe(
    true,
  )
})

test("the answer to the room goes before the request for the fields", async () => {
  const ana = await open("ana")
  await pass(300)
  const sent = sentBy(ana.wire).filter((t) => t !== "open")
  expect(sent).toEqual(["all", `field ${FIELD}`, `field ${TITLE}`])
})

test("a field that two people empty without seeing each other starts again, with a single block", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  ana.edit(adding(() => block("paragraph", "second")))
  await bruno.sees("second")
  ana.edit((doc) => bodyOf(doc).delete(0, 1))
  bruno.edit((doc) => bodyOf(doc).delete(1, 1))
  const planted = () => room.log.filter((l) => l.person === "system:realtime")
  await until(() => planted().length === 3, "start again")
  await pass(100)
  for (const { doc } of [room, ana, bruno]) expect(bodyOf(doc)).toHaveLength(1)
  ana.type("again")
  await bruno.sees("again")
  expect([ana.opens, bruno.opens]).toEqual([1, 1])
})

test("the request for another block does not overtake the delete that asks for it", async () => {
  const ana = await open("ana")
  // Only Ana has an editor in the body: nobody else would ask for the block.
  const bruno = await open("bruno", { fields: [TITLE] })
  ana.edit(adding(() => block("paragraph", "second")))
  await bruno.sees("second")
  await pass(100)
  bruno.sneak((doc) => bodyOf(doc).delete(0, 1))
  // The first character goes at once, and the delete right behind it waits for its time.
  ana.type("!")
  await pass(5)
  ana.edit((doc) => bodyOf(doc).delete(1, 1))
  await pass(200)
  expect(ana.isEditable).toBe(true)
  expect(bodyOf(room.doc)).toHaveLength(1)
  expect(room.text).toBe("")
})

test("a field asked for during a drop starts on the way back", async () => {
  const ana = await open("ana", { fields: [FIELD] })
  ana.session.openField(TITLE)
  expect(fieldsAsked(ana)).toContain(TITLE)
  ana.wire.cut()
  await pass(200)
  await ana.enters()
  expect(ana.field(TITLE)).toEqual(FREE)
  expect(bodyOf(room.doc, TITLE)).toHaveLength(1)
})

test("a field asked for while locking starts when it unlocks", async () => {
  const ana = await open("ana", { fields: [FIELD] })
  ana.session.openField(TITLE)
  room.setEditor(2)
  await pass(100)
  expect(ana.phase).toBe("readonly:editor")
  expect(bodyOf(room.doc, TITLE)).toHaveLength(0)
  room.setEditor(1)
  await until(() => ana.field(TITLE).isEditable, "start")
  expect(ana.opens).toBe(1)
})

test("whoever deletes the last block alone also gets another one", async () => {
  const ana = await open("ana")
  ana.type("gone")
  await ana.saves()
  ana.edit((doc) => bodyOf(doc).delete(0, 1))
  expect(ana.isEditable).toBe(false)
  await until(() => ana.isEditable, "start again")
  expect(bodyOf(room.doc)).toHaveLength(1)
  expect([ana.opens, ana.unmerged.length]).toEqual([1, 0])
})

test("two tabs that open a new field together end up with a single block", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  expect(fieldsAsked(ana)).toContain(TITLE)
  expect(fieldsAsked(bruno)).toContain(TITLE)
  ana.type("ana", TITLE)
  bruno.type("bruno", TITLE)
  await Promise.all([ana.saves(), bruno.saves()])
  await pass(200)
  for (const doc of [room.doc, ana.doc, bruno.doc]) {
    expect(bodyOf(doc, TITLE)).toHaveLength(1)
    expect(bodyOf(doc, FIELD)).toHaveLength(1)
  }
  expect(ana.textIn(TITLE)).toBe(room.textIn(TITLE))
  expect(bruno.textIn(TITLE)).toBe(room.textIn(TITLE))
})

test("the block that starts a field belongs to the room, with the seed the editor asks for", async () => {
  const ana = await open("ana", { fields: [] })
  ana.session.openField(TITLE, "heading")
  await until(() => ana.field(TITLE).isEditable, "start")
  const first = bodyOf(ana.doc, TITLE).get(0) as Y.XmlElement
  expect(first.nodeName).toBe("heading")
  expect(first._item?.id.client).toBe(room.gen)
})

test("a field opened later starts on the same connection, without locking the other", async () => {
  const ana = await open("ana", { fields: [FIELD] })
  ana.type("body")
  const leave = ana.session.openField(TITLE)
  expect(ana.field(TITLE).isEditable).toBe(false)
  expect(ana.isEditable).toBe(true)
  await until(() => ana.field(TITLE).isEditable, "start")
  expect([ana.asked, ana.opens]).toEqual([1, 1])
  leave()
  expect([...ana.view.fields.keys()]).toEqual([FIELD])
  await ana.saves()
  expect(room.text).toBe("body")
})

test("with no connection, a field that already exists takes edits and one that never started waits", async () => {
  const ana = await open("ana", { fields: [FIELD] })
  ana.type("body")
  await ana.saves()
  await pass(300)
  const again = await ana.reload({ online: false, ...BOTH })
  await until(() => again.isEditable, "open from the copy")
  await pass(300)
  expect(again.isEditable).toBe(true)
  expect(again.field(TITLE)).toEqual(LOCKED)
  expect(again.edit(typing("early", TITLE), TITLE)).toBe(false)
  again.type(" and more")
  await again.stores()
  again.goOnline()
  await again.enters()
  expect(again.field(TITLE)).toEqual(FREE)
  await again.saves()
  expect(room.text).toBe("body and more")
})

test("a field that does not fit locks only itself, and says so once", async () => {
  room.maxFields = 1
  const ana = await open("ana")
  await pass(300)
  expect(ana.field(TITLE)).toEqual({
    ...{ isReady: false, isEditable: false, isRefused: true },
  })
  expect(ana.field()).toEqual(FREE)
  expect(ana.issues).toEqual([
    { source: "field", field: TITLE, code: "limited" },
  ])
  ana.type("more")
  await ana.saves()
  expect(room.text).toBe("more")
  expect([ana.opens, ana.view.unmerged.length]).toEqual([1, 0])

  // Refused again on the way back, it stays locked, with no other notice.
  ana.goOffline()
  ana.goOnline()
  const asked = () => fieldsAsked(ana).filter((field) => field === TITLE)
  await until(() => asked().length === 2, "ask again")
  await until(() => ana.field(TITLE).isRefused, "be refused again")
  expect(ana.issues).toHaveLength(1)

  // Back again, it starts if it now fits.
  room.maxFields = 5
  ana.goOffline()
  ana.goOnline()
  await until(() => ana.field(TITLE).isEditable, "start on the way back")
})

test("a read-only person sees the empty field as ready, and does not ask for it to start", async () => {
  room.access.set("user:ana", "read")
  const ana = await open("ana")
  const empty = { isReady: true, isEditable: false, isRefused: false }
  expect(ana.field()).toEqual(empty)
  expect(ana.field(TITLE)).toEqual(empty)
  expect(fieldsAsked(ana)).toEqual([])

  room.edit(typing("arrived", TITLE), "user:bot", TITLE)
  await ana.sees("arrived", TITLE)
  expect(ana.field()).toEqual(empty)
  ana.goOffline()
  await pass(100)
  expect(ana.field()).toEqual(empty)
  expect(ana.phase).toBe("offline")
})

test("whoever gains write access can then open the empty field", async () => {
  room.access.set("user:ana", "read")
  const ana = await open("ana")
  room.grant("user:ana", "write")
  await until(() => ana.isEditable, "start")
  ana.type("now I can")
  await ana.saves()
  expect(room.text).toBe("now I can")
})
