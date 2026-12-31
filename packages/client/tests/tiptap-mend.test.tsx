// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import { Node } from "@tiptap/core"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import * as Y from "yjs"
import { FakeRoom, FIELD } from "./doc-room.ts"
import { adding, block, setUp, tearDown, typing } from "./doc-tab.ts"
import {
  append,
  areFine,
  heading,
  line,
  list,
  nest,
  placeOf,
  remove,
  settle,
} from "./tiptap-blocks.ts"
import { Screen, wait } from "./tiptap-screen.tsx"

await vi.hoisted(() => import("./one-clock.ts"))

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(async () => {
  cleanup()
  await wait(300)
  await tearDown()
})

/** What the room has, with the blocks in view. */
const shape = () => room.doc.getXmlFragment(FIELD).toString()

/** As a room with no space left: only what deletes gets in. */
function onlyErases(why: "day" | "full") {
  room.setBlocked(why)
  room.refuse = (update) => (Y.decodeUpdate(update).structs.length ? why : null)
}

const node = (name: string, content: string, more = {}) =>
  Node.create({ name, content, renderHTML: () => ["div", 0], ...more })

/** Blocks with fixed parts, such as one that opens and closes, and the table. */
const extensions = [
  node("detailsSummary", "text*"),
  node("detailsContent", "block+"),
  node("details", "detailsSummary detailsContent", { group: "block" }),
  node("row", "cell+", { group: "block" }),
  node("cell", "block+", {
    // As in Tiptap's table extension.
    extendNodeSchema: ({ name }: { name: string }) =>
      name === "cell" ? { tableRole: "cell" } : {},
  }),
]
const details = (...body: Y.XmlElement[]) =>
  nest(
    "details",
    block("detailsSummary", "title"),
    nest("detailsContent", ...body),
  )

/** A block with an attribute it cannot exist without. */
const figure = (content: string) =>
  node("figure", content, {
    group: "block",
    addAttributes: () => ({ url: { isRequired: true } }),
    renderHTML: () => (content ? ["figure", 0] : ["figure"]),
  })

describe("a block that two changes together broke", () => {
  test.each<[string, () => Y.XmlElement, string]>([
    [
      "an empty list",
      () => nest("bulletList"),
      "<bulletlist><listitem><paragraph></paragraph></listitem></bulletlist>",
    ],
    [
      "an empty item",
      () => list(),
      "<bulletlist><listitem><paragraph></paragraph></listitem></bulletlist>",
    ],
    [
      "an item that became a heading",
      () => list(block("heading", "milk")),
      "<bulletlist><listitem><paragraph></paragraph><heading>milk</heading></listitem></bulletlist>",
    ],
    [
      "an empty body",
      () => details(),
      "<details><detailssummary>title</detailssummary><detailscontent><paragraph></paragraph></detailscontent></details>",
    ],
    [
      "one that lost its end",
      () => nest("details", block("detailsSummary", "title")),
      "<details><detailssummary>title</detailssummary><detailscontent><paragraph></paragraph></detailscontent></details>",
    ],
    [
      "one with two parts where only one fits",
      () =>
        nest(
          "details",
          block("detailsSummary", "title"),
          block("detailsSummary"),
          nest("detailsContent", line("body")),
        ),
      "<details><detailssummary>title</detailssummary><detailscontent><paragraph>body</paragraph></detailscontent></details>",
    ],
  ])("locks nobody, and loses no text: %s", async (_, broken, mended) => {
    room.edit(typing("shopping"))
    const ana = await Screen.open(room, "ana", { extensions })
    room.edit((doc) => {
      for (const make of [broken, () => line("end")]) adding(make)(doc)
    })
    await settle(ana)
    expect(shape()).toBe(
      `<paragraph>shopping</paragraph>${mended}<paragraph>end</paragraph>`,
    )
    areFine(ana)
    ana.run((e) => e.commands.setTextSelection(1))
    ana.type("the ")
    await settle(ana)
    expect(shape()).toContain("the shopping")
  })

  test("locks nobody even when it is all the field had", async () => {
    room.edit((doc) => {
      const body = doc.getXmlFragment(FIELD)
      body.delete(0, body.length)
      body.push([nest("bulletList")])
    })
    const ana = await Screen.open(room, "ana")
    ana.type("hi")
    await settle(ana)
    expect(shape()).toContain("<listitem><paragraph>hi</paragraph></listitem>")
    areFine(ana)
  })

  test("comes back whole, also for whoever opens later, and no cell leaves its place", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => details(line("one"), line("two"))))
    const cells = [["price"], ["three", "four"], ["total"]]
    room.edit(
      adding(() =>
        nest("row", ...cells.map((all) => nest("cell", ...all.map(line)))),
      ),
    )
    const ana = await Screen.open(room, "ana", { extensions })
    const bia = await Screen.open(room, "bia", { extensions })
    for (const text of ["one", "three"]) remove(ana, text)
    for (const text of ["two", "four"]) remove(bia, text)
    await settle(ana, bia)
    const carla = await Screen.open(room, "carla", { extensions })
    areFine(ana, bia, carla)
    expect(shape()).toContain("title")
    expect(shape().match(/<cell>/g)).toHaveLength(3)
  })

  test.each([
    ["with no text", figure("inline*")],
    ["with nothing inside", figure("")],
  ])(
    "does not delete a block %s, if one of its attributes holds something",
    async (_, one) => {
      const picture = () => block("figure", "", { url: "beach.png" })
      room.edit(typing("before"))
      room.edit(adding(() => list(line("one"), line("two"), picture())))
      const ana = await Screen.open(room, "ana", { extensions: [one] })
      const bia = await Screen.open(room, "bia", { extensions: [one] })
      remove(ana, "one")
      remove(bia, "two")
      await settle(ana, bia)
      areFine(ana, bia)
      expect(shape()).toContain(
        '<listitem><paragraph></paragraph><figure url="beach.png">',
      )
    },
  )

  test("is mended after a block with an attribute the editor requires", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => block("figure", "", { url: "x" })))
    const extensions = [figure("")]
    const ana = await Screen.open(room, "ana", { extensions })
    room.edit(adding(() => list(block("heading", "milk"))))
    await settle(ana)
    areFine(ana)
    expect(shape()).toContain('<figure url="x"></figure>')
  })

  test("is mended only once, with five people in the room", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => list(line("one"), line("two"))))
    const all: Screen[] = []
    for (const name of ["ana", "bia", "carla", "davi", "eva"])
      all.push(await Screen.open(room, name))
    const [ana, bia] = all as [Screen, Screen]
    remove(ana, "one")
    heading(bia, "two")
    await settle(...all)
    expect(shape()).toContain(
      '<listitem><paragraph></paragraph><heading level="2">two',
    )
    areFine(...all)
  })

  test("is mended with the room far away too, when the tab next in line to fix it sees it last", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => list(line("one"), line("two"))))
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    const trip = 460
    for (const { wire } of [ana, bia]) wire.delay = trip / 2
    remove(ana, "one")
    await wait(trip - 40)
    remove(bia, "two")
    await wait(3 * trip)
    await settle(ana, bia)
    areFine(ana, bia)
    expect(shape()).toContain("<listitem><paragraph></paragraph></listitem>")
  })

  test("does not wait for read-only people, or for agents, however many there are", async () => {
    room.edit(typing("before"))
    const readers: Screen[] = []
    const read = async (name: string) => {
      room.access.set(`user:${name}`, "read")
      const reader = new Screen(room, name)
      await reader.until(() => reader.text === "before", "read")
      readers.push(reader)
    }
    // Whoever comes after the tenth connection goes ahead in the order of names.
    await read("r0")
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    for (let i = 1; i < 17; i++) await read(`r${i}`)
    const agents = Array.from({ length: 12 }, (_, i) => ({
      ...{ id: `a${i}`, actor: "agent:writer", by: "user:ana" },
      ...{ name: "Writer", level: "write", state: null, kit: null },
    }))
    room.tell({ t: "people", set: agents, gone: [] })
    room.edit(adding(() => nest("bulletList")))
    await wait(6_000)
    areFine(ana, bia)
    expect(readers.flatMap(({ issues }) => issues)).toEqual([])
    expect(shape().match(/<listitem>/g)).toHaveLength(1)
  })

  test("does not warn a read-only person before everyone had their chance, with or without the editor", async () => {
    room.edit(typing("before"))
    room.access.set("user:lia", "read")
    const lia = new Screen(room, "lia")
    await lia.until(() => lia.text === "before", "read")
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    const set = Array.from({ length: 30 }, (_, i) => ({
      ...{ id: `a${i}`, actor: `user:p${i}`, name: `p${i}` },
      ...{ level: "write", state: null, kit: null },
    }))
    room.tell({ t: "people", set, gone: [] })
    await wait(200)
    room.edit(adding(() => nest("bulletList")))
    await wait(11_000)
    areFine(ana, bia)
    expect(lia.issues).toEqual([])
    expect(shape().match(/<listitem>/g)).toHaveLength(1)
  })

  test("does not warn them with the room far away either, when only the last in the queue has the editor", async () => {
    room.edit(typing("before"))
    room.access.set("user:lia", "read")
    const lia = new Screen(room, "lia")
    await lia.until(() => lia.text === "before", "read")
    const ana = await Screen.open(room, "ana")
    const set = Array.from({ length: 4 }, (_, i) => ({
      ...{ id: `0${i}`, actor: `user:p${i}`, name: `p${i}` },
      ...{ level: "write", state: null, kit: null },
    }))
    room.tell({ t: "people", set, gone: [] })
    await wait(200)
    for (const { wire } of [ana, lia]) wire.delay = 230
    room.edit(adding(() => nest("bulletList")))
    await wait(7_000)
    areFine(ana)
    expect(lia.issues).toEqual([])
    expect(shape().match(/<listitem>/g)).toHaveLength(1)
  })

  test("does not lock when two people mend it at the same instant", async () => {
    room.edit(typing("before"))
    const ana = await Screen.open(room, "ana", { extensions })
    const bia = await Screen.open(room, "bia", { extensions })
    for (const { inside } of [ana, bia]) inside?.presence.clear()
    room.edit(
      adding(() => nest("details", nest("detailsContent", line("body")))),
    )
    await settle(ana, bia)
    areFine(ana, bia)
    expect(shape().match(/<detailssummary>/g)).toHaveLength(1)
  })

  test("lets undo bring back the line I deleted, without touching another", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => nest("blockquote", line("one"), line("two"))))
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    ana.run((e) => e.commands.setTextSelection(1))
    ana.type("new ")
    ana.history.stopCapturing()
    await settle(ana)
    remove(ana, "one")
    remove(bia, "two")
    await settle(ana, bia)
    ana.run((e) => e.commands.undo())
    await settle(ana, bia)
    expect(room.text).toContain("new before")
    expect(shape()).toContain(">one<")
  })

  test("does not take away the undo of whoever lost a line", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => list(line("one"), line("two"))))
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    append(ana, "before", " new")
    await settle(ana)
    const { history } = ana
    remove(bia, "two")
    await wait(5)
    remove(ana, "one")
    append(ana, "two", "zz")
    await settle(ana, bia)
    expect(ana.history).toBe(history)
    expect(ana.editor.can().undo()).toBe(true)
  })

  test("does not take away the undo of another field either, as the network comes back", async () => {
    room.edit(typing("before"))
    const fields = [{ field: FIELD }, { field: "title" }]
    const ana = await Screen.open(room, "ana", { fields })
    await ana.until(() => ana.in("title").isEditable, "start")
    ana.type("my title", "title")
    await ana.saves()
    ana.wire.cut()
    await wait(5)
    room.edit(adding(() => nest("bulletList")))
    room.edit(typing("!", "title"), "user:bot", "title")
    await wait(5_000)
    ana.run((e) => e.commands.undo(), "title")
    await ana.saves()
    expect(room.textIn("title")).toBe("!")
  })

  test("does not warn a read-only person, if someone mends it soon", async () => {
    room.edit(typing("before"))
    room.access.set("user:lia", "read")
    const lia = new Screen(room, "lia")
    const ana = await Screen.open(room, "ana")
    room.edit(adding(() => nest("bulletList")))
    await settle(ana)
    await wait(3_000)
    expect(lia.text).toContain("before")
    expect(lia.issues).toEqual([])
  })

  test("warns them, if there are only read-only people", async () => {
    room.edit(typing("before"))
    room.access.set("user:lia", "read")
    const lia = new Screen(room, "lia")
    await lia.until(() => lia.text === "before", "read")
    room.edit(adding(() => nest("bulletList")))
    await wait(3_000)
    expect(lia.issues.map(({ code }) => code)).toEqual(["invalid_content"])
  })

  test("waits for the day to change, if nothing more fits today", async () => {
    room.edit(typing("before"))
    const ana = await Screen.open(room, "ana")
    onlyErases("day")
    await wait(50)
    room.edit(adding(() => list(block("heading", "milk"))))
    await wait(3_000)
    expect(ana.session?.get().status).toEqual({ phase: "live" })
    expect(ana.editor.isEditable).toBe(false)
    room.refuse = () => null
    room.setBlocked(null)
    await settle(ana)
    expect(ana.editor.isEditable).toBe(true)
  })

  test("goes away from a full doc if it is empty, and everyone can still delete", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => list(line("one"), line("two"))))
    room.edit(adding(() => line("a lot of text")))
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    onlyErases("full")
    await wait(100)
    remove(ana, "one")
    remove(bia, "two")
    await settle(ana, bia)
    remove(ana, "a lot of text")
    await settle(ana, bia)
    areFine(ana, bia)
    expect(shape()).toBe("<paragraph>before</paragraph>")
  })

  test("leaves a cell in place, with a warning: without it, the others would change column", async () => {
    room.edit(typing("before"))
    const cells = [["price"], ["three", "four"], ["total"]]
    const row = () =>
      nest("row", ...cells.map((all) => nest("cell", ...all.map(line))))
    room.edit(adding(row))
    const ana = await Screen.open(room, "ana", { extensions })
    const bia = await Screen.open(room, "bia", { extensions })
    onlyErases("day")
    await wait(100)
    remove(ana, "three")
    remove(bia, "four")
    await settle(ana, bia)
    expect(shape().match(/<cell>/g)).toHaveLength(3)
    expect(ana.issues.map(({ code }) => code)).toContain("invalid_content")
    room.refuse = () => null
    room.setBlocked(null)
    await settle(ana, bia)
    expect([ana, bia].every(({ editor }) => editor.isEditable)).toBe(true)
    expect(shape().match(/<cell>/g)).toHaveLength(3)
  })

  test("stays as it is if the editor does not know the block, with a single warning", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("hi")
    await settle(ana)
    room.edit(adding(() => nest("mystery", nest("bulletList"))))
    await ana.until(() => ana.issues.length, "warn")
    room.edit(adding(() => line("more")))
    await wait(3_000)
    expect(ana.issues).toHaveLength(1)
    expect(ana.editor.isEditable).toBe(false)
    expect(shape()).toContain("<mystery><bulletlist></bulletlist></mystery>")
  })

  test("gives a warning for one in another field too, in the same editor", async () => {
    room.edit(adding(() => block("mystery")))
    room.edit(
      adding(() => block("mystery"), "notes"),
      "user:bot",
      "notes",
    )
    const ana = new Screen(room, "ana")
    await ana.until(() => ana.issues.length, "warn")
    ana.redraw({ fields: [{ field: "notes" }] })
    await ana.until(() => ana.issues.length > 1, "warn again")
    expect(ana.issues).toMatchObject([{ field: FIELD }, { field: "notes" }])
  })

  test("keeps whoever was typing in it on their own line", async () => {
    room.edit(typing("before"))
    room.edit(adding(() => list(line("one"), line("two"), line("my line"))))
    room.edit(adding(() => line("end")))
    const all: Screen[] = []
    for (const name of ["ana", "bia", "eva", "davi"])
      all.push(await Screen.open(room, name))
    const [ana, bia, eva, davi] = all as [Screen, Screen, Screen, Screen]
    eva.run((e) => e.commands.setTextSelection(placeOf(eva, "my line").to - 1))
    davi.run((e) => e.commands.setTextSelection(placeOf(davi, "two").to - 1))
    remove(ana, "one")
    heading(bia, "two")
    await settle(...all)
    areFine(...all)
    eva.type(" good")
    davi.type(" and a half")
    await settle(...all)
    expect(shape()).toContain(
      '<listitem><paragraph></paragraph><heading level="2">two and a half</heading><paragraph>my line good</paragraph></listitem>',
    )
  })

  test("keeps the focus of whoever was typing, after another person mends it", async () => {
    room.edit(typing("before"))
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    const typist = [ana, bia].find(({ inside }) => {
      const { peers, me } = inside?.presence ?? {}
      return [...(peers?.keys() ?? [])].sort()[1] === me
    })
    if (!typist) throw new Error("not open")
    typist.run((e) => e.commands.focus())
    // As in the browser: a locked editor loses focus at once.
    const { view } = typist.editor
    vi.spyOn(view, "hasFocus").mockImplementation(() => view.editable)
    const focus = vi.spyOn(view, "focus")
    room.edit(adding(() => nest("bulletList")))
    await settle(ana, bia)
    areFine(ana, bia)
    expect(focus).toHaveBeenCalled()
  })
})
