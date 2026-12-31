import { DOC, packDoc, readDoc } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test } from "vitest"
import * as Y from "yjs"
import { copiesOf } from "./broken-disk.ts"
import { FakeRoom, FIELD } from "./doc-room.ts"
import {
  block,
  bodyOf,
  pass,
  setUp,
  Tab,
  tearDown,
  typing,
  until,
} from "./doc-tab.ts"

const TITLE = "title"

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(tearDown)

const open = (person: string) => Tab.open(room, person)

const seen = (tab: Tab) => tab.view.unmerged.map(({ text, why }) => [text, why])

/** The room refuses a single edit. `onAsked` runs when the tab asks for the doc again. */
async function startOver(tab: Tab, onAsked = () => {}) {
  const { wire } = tab
  const send = wire.send.bind(wire)
  wire.send = (data) => {
    send(data)
    if (typeof data !== "string" && readDoc(data)?.t === "open") onAsked()
  }
  room.refuse = () => "full"
  tab.type("did not fit")
  await until(() => tab.opens === 2, "ask again")
  room.refuse = null
}

test("starting over uses the same connection and another number, with no other ticket", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  const { key, doc } = ana.view
  await startOver(ana)
  await ana.enters()
  expect([ana.asked, ana.wires.length]).toEqual([1, 1])
  const [first, second] = ana.wire.openings
  expect(second?.n).toBeGreaterThan(first?.n ?? 0)
  expect(ana.view.key).not.toBe(key)
  expect(ana.doc).not.toBe(doc)
  expect(seen(ana)).toEqual([["did not fit", "full"]])

  ana.type("now it fits")
  await bruno.sees("now it fits")
  bruno.type(", and me")
  await ana.sees("now it fits, and me")
  // For the others, nobody left or came back.
  expect(bruno.inside.get().others).toHaveLength(1)
  expect(bruno.wire.got.filter((t) => t === "init")).toHaveLength(1)
})

test("what arrives for the earlier request does not count for the current one", async () => {
  const ana = await open("ana")
  const { wire } = ana
  const stale = new Y.Doc()
  bodyOf(stale).push([block("paragraph", "of another document")])
  const update = Y.encodeStateAsUpdate(stale)
  const [first] = wire.openings
  let told = 0
  // The room has not read the new request yet: all of this belongs to the one before.
  await startOver(ana, () => {
    told++
    wire.say(packDoc("edit", 0, update))
    wire.say(packDoc("all", first?.n ?? 0, update))
    wire.say(packDoc("ask", 0, Y.encodeStateVector(new Y.Doc())))
    wire.say(packDoc("saved", 99))
    wire.say({ t: "sum", sum: "from before" })
    wire.say({ t: "refused", block: DOC, n: 1, code: "full" })
    wire.say({ t: "refused", block: DOC, field: FIELD, code: "limited" })
  })
  await ana.enters()
  await pass(500)
  // Once to find out what went in, and again with the new document.
  expect([told, ana.opens]).toEqual([2, 3])
  expect(ana.text).toBe("")
  expect(ana.field().isRefused).toBe(false)
  expect(seen(ana)).toEqual([["did not fit", "full"]])
  expect(ana.issues.map(({ source }) => source)).toEqual(["unmerged"])
  ana.type("more")
  await ana.saves()
  expect(room.text).toBe("more")
})

test("a room that does not know which document it has makes nobody start over", async () => {
  const ana = await open("ana")
  ana.type("one")
  await ana.saves()
  await pass(300)
  room.toldGen = 0
  ana.goOffline()
  ana.type(" two")
  ana.goOnline()
  await ana.enters()
  await ana.saves()
  await pass(300)
  expect([ana.opens, ana.unmerged.length]).toEqual([2, 0])
  expect(ana.view.hasCopy).toBe(true)
  expect(room.text).toBe("one two")

  // The copy is still the one of the same document.
  const again = await ana.reload({ online: false })
  await until(() => again.isReady, "open from the copy")
  expect(again.text).toBe("one two")
  room.toldGen = null
  again.goOnline()
  await again.enters()
  expect([again.opens, again.unmerged.length]).toEqual([1, 0])
  expect(again.view.hasCopy).toBe(true)
})

test("whoever enters before the room knows starts keeping once it does", async () => {
  room.toldGen = 0
  const ana = await open("ana")
  ana.type("one")
  await ana.saves()
  await pass(300)
  room.toldGen = null
  room.setEditor(0)
  await pass(300)
  ana.type(" two")
  await ana.saves()
  await pass(300)
  expect(ana.view).toMatchObject({ hasCopy: true, save: "saved" })
  expect(ana.opens).toBe(1)
  expect(await copiesOf(room)).toHaveLength(1)
  const again = await ana.reload({ online: false })
  await until(() => again.isReady, "open from the copy")
  expect(again.text).toBe("one two")
})

test("while the room does not know, what is still to send is not kept, and the screen says so", async () => {
  room.toldGen = 0
  const ana = await open("ana")
  ana.goOffline()
  ana.type("only here")
  await until(() => ana.view.save === "unsaved", "warn")
  const again = await ana.reload({ online: false })
  await again.offers("only here")
})

test("with the doc down, editing goes on from the copy, and everything goes on the way back", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  ana.type("one")
  await bruno.sees("one")
  const { key } = ana.view
  room.shut("unavailable")
  ana.type(" two")
  await until(() => ana.phase === "connecting", "find out")
  expect(ana.isEditable).toBe(true)
  expect(ana.text).toBe("one two")
  ana.type(" three")
  await ana.stores()
  expect(ana.issues).toContainEqual({ source: "doc", code: "unavailable" })
  // The room is still up: only the doc does not open.
  expect(ana.inside.get().status.phase).toBe("live")
  expect(ana.view.unmerged).toEqual([])

  room.shutting = null
  await ana.enters()
  await ana.saves()
  await bruno.enters()
  expect(ana.view.key).toBe(key)
  expect([ana.asked, ana.wires.length]).toEqual([1, 1])
  expect(room.text).toBe("one two three")
  await bruno.sees("one two three")
})

test("opening with the doc down writes in what the copy already had", async () => {
  const ana = await open("ana")
  ana.type("one")
  await ana.saves()
  await pass(300)
  room.shutting = "unavailable"
  const again = await ana.reload()
  await until(() => again.isEditable, "open from the copy")
  again.type(" two")
  await again.stores()
  const third = await again.reload()
  await until(() => third.text === "one two", "lose nothing")
  room.shutting = null
  await third.enters()
  await third.saves()
  expect(room.text).toBe("one two")
})

test.each(["not_found", "disabled"] as const)(
  "a doc closed by %s becomes unmerged text, and the room goes on",
  async (code) => {
    const ana = await open("ana")
    ana.type("one")
    await ana.saves()
    room.shut(code)
    ana.type(" two")
    await until(() => ana.phase === `closed:${code}`, "close the doc")
    expect(seen(ana)).toEqual([["two", "access"]])
    expect(ana.view).toMatchObject({ doc: null, save: "saved" })
    expect(ana.edit(typing("more"))).toBe(false)
    await pass(500)
    expect(ana.inside.get().status.phase).toBe("live")
    expect(ana.inside.share({ at: "another place" })).toBe(true)
    expect([ana.asked, ana.wires.length, ana.opens]).toEqual([1, 1, 1])
    expect(await copiesOf(room)).toEqual([])

    // The doc exists again: whoever tries again gets in, and the unmerged text is still there.
    room.shutting = null
    ana.client.retry()
    await ana.enters()
    expect(ana.text).toBe("one")
    expect(seen(ana)).toEqual([["two", "access"]])
    expect([ana.asked, ana.wires.length]).toEqual([1, 1])
  },
)

test("with a relay that keeps no docs, the screen says it once, and a network that comes back does not ask again", async () => {
  room.shutting = "disabled"
  const ana = new Tab(room, "ana")
  await until(() => ana.phase === "closed:disabled", "find out")
  ana.goOffline()
  ana.goOnline()
  await until(() => ana.wires.length === 2, "come back")
  await pass(1_000)
  expect(ana.inside.get()).toMatchObject({
    ...{ status: { phase: "live" }, save: "saved" },
  })
  expect(ana.phase).toBe("closed:disabled")
  expect(ana.isReady).toBe(false)
  expect(ana.opens).toBe(1)
  const all = ana.issues.filter(({ source }) => source === "doc")
  expect(all).toEqual([{ source: "doc", code: "disabled" }])
})

test("a field rebuilt by a restart follows the other one, and loses nothing of its own", async () => {
  const ana = await Tab.open(room, "ana", { fields: [FIELD, TITLE] })
  ana.type("title", TITLE)
  await ana.saves()
  await startOver(ana)
  await ana.enters()
  expect(ana.textIn(TITLE)).toBe("title")
  expect(ana.view.unmerged.map(({ field }) => field)).toEqual([FIELD])
})

test.each(["bad_message", "too_big"] as const)(
  "an edit that closes the connection with %s becomes unmerged text, and the way back is clean",
  async (code) => {
    const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
    ana.type("one")
    await bruno.sees("one")
    await ana.saves()
    let choked = 0
    room.choke = (update) => {
      const isBad = JSON.stringify([...update]).includes(
        JSON.stringify([...new TextEncoder().encode("poison")]).slice(1, -1),
      )
      if (isBad) choked++
      return isBad ? code : null
    }
    ana.type(" poison")
    await until(() => ana.phase === `closed:${code}`, "close")
    await ana.offers("poison")
    expect(seen(ana)).toEqual([["poison", "malformed"]])
    expect(ana.view.save).toBe("saved")
    expect(ana.inside.get().status).toEqual({ phase: "closed", reason: code })
    await pass(60_000)
    expect([choked, ana.wires.length]).toEqual([1, 1])

    ana.client.retry()
    await ana.enters()
    expect(ana.text).toBe("one")
    ana.type(" good")
    await ana.saves()
    await bruno.sees("one good")
    expect(seen(ana)).toEqual([["poison", "malformed"]])
    expect([choked, ana.wires.length]).toEqual([1, 2])
    // Not even after a reload is the text the room cannot read sent again.
    const again = await ana.reload()
    await again.enters()
    await pass(500)
    expect(again.text).toBe("one good")
    expect(seen(again)).toEqual([["poison", "malformed"]])
    expect(choked).toBe(1)
  },
)

test("the cursor does not take the blame for the edit that closed the room", async () => {
  const ana = await open("ana")
  ana.type("one")
  await ana.saves()
  room.choke = () => "bad_message"
  ana.type(" two")
  ana.inside.share({ at: "here" })
  await until(() => ana.phase === "closed:bad_message", "close")
  await ana.offers("two")
})

test("whoever stops because of their presence neither loses nor sets aside the doc", async () => {
  const ana = await open("ana")
  ana.type("one")
  await ana.saves()
  await pass(300)
  ana.wire.cut(1007, "not a frame")
  await pass(50)
  expect(ana.view.unmerged.map(({ text }) => text)).toEqual([])
})
