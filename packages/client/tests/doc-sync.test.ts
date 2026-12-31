import {
  MAX_CATCH_UP_BYTES,
  packDoc,
  readDoc,
} from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import * as Y from "yjs"
import { FakeRoom, FIELD, Wire } from "./doc-room.ts"
import {
  adding,
  block,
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

const pair = () => Promise.all([Tab.open(room, "ana"), Tab.open(room, "bruno")])

test("what one person writes shows up for the other, and the room confirms it", async () => {
  const [ana, bruno] = await pair()
  ana.type("hi ")
  expect(ana.view.save).toBe("saving")
  await bruno.sees("hi")
  bruno.type("there")
  await ana.sees("hi there")
  await Promise.all([ana.saves(), bruno.saves()])
  expect(room.text).toBe("hi there")
})

test("characters in a row go together, and the first one does not wait", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(100)
  for (const letter of "abc") ana.type(letter)
  await pass(1)
  expect(ana.wire.messages("edit")).toHaveLength(1)
  for (const letter of "defghij") {
    ana.type(letter)
    await pass(5)
  }
  await ana.saves()
  expect(room.text).toBe("abcdefghij")
  expect(ana.wire.messages("edit").length).toBeLessThan(6)
})

test("a clock that goes back one hour does not hold back the characters that follow", async () => {
  const ana = await Tab.open(room, "ana")
  ana.type("one")
  await ana.saves()
  vi.setSystemTime(Date.now() - 3_600_000)
  ana.type(" two")
  await ana.saves()
  expect(room.text).toBe("one two")
})

test("what is written offline arrives on the way back, and so does the other person's", async () => {
  const [ana, bruno] = await pair()
  ana.type("shared ")
  await bruno.sees("shared")
  bruno.goOffline()
  await until(() => bruno.phase === "offline", "drop")
  const { status } = bruno.view
  bruno.type("offline")
  await bruno.stores()
  await pass(3_000)
  expect(bruno.view.status).toEqual({ ...status, isBrief: false })
  ana.edit(adding(() => block("paragraph", "from Ana")))
  bruno.goOnline()
  await until(() => room.text === "shared offline\nfrom Ana", "join both")
  await Promise.all([ana.saves(), bruno.saves()])
  expect(bruno.text).toBe(room.text)
  expect(ana.text).toBe(room.text)
})

test.each([
  ["as the network comes back", true],
  ["with the network up", false],
])(
  "an app error while showing the doc does not take the tab out of the room: %s",
  async (_, isAway) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const [ana, bruno] = await pair()
    ana.type("hi")
    await bruno.sees("hi")
    if (isAway) {
      bruno.goOffline()
      await until(() => bruno.phase === "offline", "drop")
    }
    let breaks = true
    bruno.doc.getXmlFragment(FIELD).observeDeep(() => {
      if (!breaks) return
      breaks = false
      throw new Error("the app failed")
    })
    ana.type(" all")
    await ana.saves()
    if (isAway) bruno.goOnline()
    await bruno.sees("hi all")
    expect([breaks, errors.mock.calls.length]).toEqual([false, 1])
    bruno.type("!")
    await ana.sees("hi all!")
    await bruno.saves()
    expect(bruno.phase).toBe("live")
  },
)

test("an edit lost in a drop goes again, only once", async () => {
  const [ana, bruno] = await pair()
  await pass(50)
  ana.type("on the wire")
  await pass(1)
  ana.wire.cut()
  await bruno.sees("on the wire")
  await ana.saves()
  expect(room.text).toBe("on the wire")
  expect(ana.view.unmerged).toEqual([])
})

test("without the room's confirmation, it does not say it is saved", async () => {
  const ana = await Tab.open(room, "ana")
  ana.wire.loses.add("saved")
  ana.type("saved with no notice")
  await pass(500)
  expect(room.text).toBe("saved with no notice")
  expect(ana.view.save).toBe("saving")
  ana.wire.cut()
  await ana.enters()
  await ana.saves()
  expect(room.log.filter((l) => l.person === "user:ana")).toHaveLength(1)
})

test("on the way back, it asks only for what is missing", async () => {
  const [ana, bruno] = await pair()
  ana.type("x".repeat(5_000))
  await bruno.sees("x".repeat(5_000))
  bruno.goOffline()
  ana.type("end")
  await ana.saves()
  bruno.goOnline()
  await bruno.sees("xend")
  const [opening] = bruno.wire.openings
  const known = Y.decodeStateVector(opening?.vector ?? new Uint8Array([0]))
  expect(known.get(ana.doc.clientID)).toBeGreaterThanOrEqual(5_000)
  expect(opening?.editor).toBe(1)
  expect(bruno.wire.query.has("doc")).toBe(true)
})

test("a long vector goes in a message, and not in the URL", async () => {
  room.edit((doc) => {
    for (let i = 0; i < 400; i++) {
      const other = new Y.Doc()
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
      typing("a")(other)
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
    }
  })
  const ana = await Tab.open(room, "ana")
  ana.wire.cut()
  await ana.enters()
  expect(ana.wires).toHaveLength(2)
  expect(ana.wire.query.has("doc")).toBe(false)
  expect(ana.wire.url.length).toBeLessThan(2_000)
  expect(ana.wire.messages("open")).toHaveLength(1)
  ana.type("end")
  await ana.saves()
  expect(room.text).toBe(`${"a".repeat(400)}end`)
})

test("a read-only person sees everything, and sends nothing", async () => {
  room.access.set("user:bruno", "read")
  const [ana, bruno] = await pair()
  expect(bruno.phase).toBe("readonly:permission")
  expect(bruno.isEditable).toBe(false)
  ana.type("to read")
  await bruno.sees("to read")
  bruno.sneak(typing("NOT"))
  await pass(500)
  for (const t of ["edit", "all"]) expect(bruno.wire.messages(t)).toEqual([])
  expect(bruno.wire.frames("field")).toEqual([])
  expect(bruno.view.save).toBe("saved")
})

test("losing and gaining write access locks and unlocks at once", async () => {
  const [ana, bruno] = await pair()
  bruno.type("before ")
  await ana.sees("before")
  room.grant("user:bruno", "read")
  await until(() => bruno.phase === "readonly:permission", "lock")
  expect(bruno.edit(typing("NOT"))).toBe(false)
  expect(bruno.view.unmerged).toEqual([])
  ana.type("from Ana ")
  await bruno.sees("from Ana")
  room.grant("user:bruno", "write")
  await until(() => bruno.phase === "live", "unlock")
  bruno.type("after")
  await ana.sees("before from Ana after")
})

test("the ticket of a read-only person locks before the room answers", async () => {
  const ana = await Tab.open(room, "ana")
  ana.goOffline()
  room.access.set("user:ana", "read")
  ana.goOnline()
  await until(() => ana.wires.length === 2, "come back")
  expect(ana.wire.got).toEqual([])
  expect(ana.isEditable).toBe(false)
})

test("nothing leaves a tab locked by the editor, not even when it comes back", async () => {
  const ana = await Tab.open(room, "ana")
  ana.type("from the old editor ")
  await ana.saves()
  room.setEditor(2)
  await until(() => ana.phase === "readonly:editor", "lock")
  ana.sneak(typing("NOT"))
  ana.wire.cut()
  await until(() => ana.wires.length === 2, "come back")
  await until(() => ana.phase === "readonly:editor", "stay locked")
  await pass(1_000)
  expect(ana.wires).toHaveLength(2)
  expect(room.text).toBe("from the old editor ")
  expect(ana.view.unmerged).toEqual([])
})

test("many edits together go in messages that fit the limit", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(50)
  for (let i = 0; i < 4; i++) ana.type(`${i}`.repeat(600_000))
  await ana.saves()
  expect(ana.wire.messages("edit").length).toBeGreaterThan(1)
  expect(ana.wires).toHaveLength(1)
  expect(room.text.length).toBe(2_400_000)
})

test("text that comes back with more than fits becomes unmerged text", async () => {
  const ana = await Tab.open(room, "ana")
  ana.type("stays ")
  await ana.saves()
  ana.goOffline()
  ana.type("y".repeat(MAX_CATCH_UP_BYTES + 1))
  ana.goOnline()
  await until(() => ana.view.unmerged.length === 1, "offer")
  expect(ana.view.unmerged[0]?.why).toBe("too_big")
  expect(ana.view.unmerged[0]?.text).toHaveLength(MAX_CATCH_UP_BYTES + 1)
  await ana.enters()
  // The restart is on the same connection, and only it answers the room's request.
  expect(ana.wires).toHaveLength(2)
  const [answer, ...rest] = ana.wire.messages("all")
  expect(answer?.data.byteLength).toBeLessThan(100)
  expect(rest).toEqual([])
  expect(ana.text).toBe("stays ")
})

test("a room that lost a part asks for everything again", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(50)
  const { hear } = room
  let lost = 0
  room.hear = (wire, frame) => {
    const isEdit = frame instanceof Uint8Array && readDoc(frame)?.t === "edit"
    if (!isEdit || lost++) hear.call(room, wire, frame)
  }
  ana.type("one ")
  await pass(30)
  ana.type("two")
  await until(() => room.text === "one two", "arrive in full")
  expect(ana.wire.got.filter((t) => t === "ask")).toHaveLength(2)
  await ana.saves()
})

test("a doc closed before it opens connects to nothing and shows nothing", async () => {
  room.refuse = () => "shape"
  const before = await Tab.open(room, "ana")
  before.type("unmerged")
  await before.offers("unmerged")
  before.close()
  await pass(100)
  const wires = Wire.all.length
  // At each point on the way: before the unmerged text, the copy and the ticket.
  for (let turns = 0; turns < 30; turns++) {
    const ana = new Tab(room, "ana")
    for (let i = 0; i < turns; i++)
      await new Promise((done) => setImmediate(done))
    ana.close()
    await pass(30)
    expect(ana.view).toMatchObject({ doc: null, unmerged: [] })
  }
  await pass(200)
  expect(Wire.all).toHaveLength(wires)
})

test("a repeated request from the room counts nothing as saved too soon", async () => {
  const ana = await Tab.open(room, "ana")
  await pass(50)
  ana.wire.say(packDoc("ask", 0, Y.encodeStateVector(room.doc)))
  await pass(10)
  expect(ana.view.save).toBe("saved")
  expect(Wire.all).toHaveLength(1)
})
