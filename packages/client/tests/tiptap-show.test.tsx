// @vitest-environment jsdom
import { act, cleanup } from "@testing-library/react"
import { Extension } from "@tiptap/core"
import { Plugin, type PluginSpec } from "@tiptap/pm/state"
import { DecorationSet } from "@tiptap/pm/view"
import { ySyncPluginKey } from "@tiptap/y-tiptap"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { FakeRoom, FIELD } from "./doc-room.ts"
import { adding, bodyOf, setUp, tearDown, typing } from "./doc-tab.ts"
import { append, areFine, line, settle } from "./tiptap-blocks.ts"
import { Screen, wait } from "./tiptap-screen.tsx"

let room: FakeRoom
beforeEach(() => {
  setUp()
  vi.spyOn(console, "error").mockImplementation(() => {})
  room = new FakeRoom("wiki:acme:1")
})
afterEach(async () => {
  cleanup()
  await wait(300)
  await tearDown()
})

const plugin = (name: string, spec: PluginSpec<unknown>) =>
  Extension.create({ name, addProseMirrorPlugins: () => [new Plugin(spec)] })

/** A plugin of the app that fails when Bruno's text arrives. */
const failing = (state: { times: number }) =>
  plugin("failing", {
    state: {
      init: () => null,
      apply(tr) {
        const isBruno = tr.doc.textContent.includes("bruno")
        if (tr.getMeta(ySyncPluginKey) && isBruno && state.times-- > 0)
          throw new Error("the app failed")
      },
    },
  })

/**
 * The same, but it fails while drawing: the editor state already changed, and the screen did not.
 */
const failingToDraw = (state: { times: number }) =>
  plugin("failing", {
    props: {
      decorations({ doc }) {
        if (doc.textContent.includes("bruno") && state.times-- > 0)
          throw new Error("the app failed")
        return DecorationSet.empty
      },
    },
  })

/** The person types: the browser changes the screen, and ProseMirror reads it. */
async function press(screen: Screen, letter: string) {
  const text = screen.editor.view.dom.querySelector("p")?.firstChild as Text
  screen.run(() => {
    text.data += letter
    document.getSelection()?.collapse(text, text.data.length)
  })
  await wait(100)
}

const attribute = ({ editor }: Screen) =>
  editor.view.dom.getAttribute("contenteditable")

describe("what the editor could not show", () => {
  test.each([
    ["with the network up", false],
    ["as the network comes back", true],
  ])(
    "is not deleted from everyone's doc, and shows up right after: %s",
    async (_, isAway) => {
      room.edit(typing("begin"))
      const extensions = [failing({ times: 1 })]
      const ana = await Screen.open(room, "ana", { extensions })
      if (isAway) {
        ana.wire.cut()
        await wait(5)
      }
      room.edit(adding(() => line("from bruno")))
      await wait(isAway ? 2_000 : 200)
      expect(attribute(ana)).toBe("true")
      append(ana, "begin", "x")
      await settle(ana)
      expect(room.text).toBe("beginx\nfrom bruno")
      expect(ana.text).toBe(room.text)
    },
  )

  test("is not deleted when the failure is in the drawing", async () => {
    room.edit(typing("begin"))
    const state = { times: 1 }
    const extensions = [failingToDraw(state)]
    const ana = await Screen.open(room, "ana", { extensions })
    ana.run((e) => {
      e.commands.setTextSelection(6)
      e.view.focus()
    })
    room.edit((doc) => bodyOf(doc).insert(0, [line("from bruno")]))
    await wait(200)
    expect(attribute(ana)).toBe("true")
    await press(ana, "x")
    await settle(ana)
    expect(room.text).toBe("from brunox\nbegin")
    state.times = Infinity
    room.edit(adding(() => line("end")))
    await wait(200)
    expect(attribute(ana)).toBe("false")
    await press(ana, "y")
    await wait(2_000)
    expect(room.text).toBe("from brunox\nbegin\nend")
    expect(ana.issues).toMatchObject([
      { code: "invalid_content", detail: new Error("the app failed") },
    ])
    state.times = 0
    room.edit(adding(() => line("more")))
    await ana.until(() => attribute(ana) === "true", "unlock")
    expect(ana.text).toBe(room.text)
  })

  test("is not deleted when it came from another editor on the same screen", async () => {
    room.edit(typing("begin"))
    const ana = await Screen.open(room, "ana", {
      fields: [{ field: FIELD }, { field: FIELD, color: "#112233" }],
      extensions: [failing({ times: 1 })],
    })
    await wait(100)
    const [one, two] = ana.born
    const write = () => one?.view.dispatch(one.state.tr.insertText(" bruno", 6))
    expect(() => act(write)).toThrow("the app failed")
    await wait(300)
    act(() => two?.view.dispatch(two.state.tr.insertText("x", 1)))
    await settle(ana)
    expect(room.text).toBe("xbegin bruno")
  })

  test("keeps the editor locked while it cannot be shown, with a warning", async () => {
    room.edit(typing("begin"))
    const busy = plugin("busy", {
      view(view) {
        view.dispatch(view.state.tr.setMeta("busy", 1))
        return {}
      },
    })
    const extensions = [failing({ times: Infinity }), busy]
    const ana = await Screen.open(room, "ana", { extensions })
    room.edit(adding(() => line("from bruno")))
    await wait(200)
    expect(ana.editor.isEditable).toBe(false)
    ana.type("x")
    await wait(3_000)
    expect(room.text).toBe("begin\nfrom bruno")
    expect(ana.issues).toMatchObject([
      { code: "invalid_content", detail: new Error("the app failed") },
    ])
    room.edit((doc) => bodyOf(doc).delete(1, 1))
    await ana.until(() => ana.editor.isEditable, "unlock")
    append(ana, "begin", "x")
    await settle(ana)
    expect(room.text).toBe("beginx")
  })

  test.each([
    ["in the text", failing],
    ["in the drawing", failingToDraw],
  ])(
    "does not add one more listener to the document at each try, when it fails %s",
    async (_, fail) => {
      room.edit(typing("begin"))
      const extensions = [fail({ times: Infinity })]
      const ana = await Screen.open(room, "ana", { extensions })
      const { doc } = ana
      const heard = () =>
        [...doc._observers].map(([name, all]) => [name, all.size])
      room.edit(adding(() => line("from bruno")))
      await wait(100)
      const before = heard()
      for (const letter of "abcdefgh") {
        room.edit(typing(letter))
        await wait(20)
      }
      expect(heard()).toEqual(before)
    },
  )

  test("is not tried again at each character of another field", async () => {
    const state = { times: Infinity }
    room.edit(typing("begin"))
    const ana = await Screen.open(room, "ana", {
      fields: [{ field: FIELD }, { field: "title" }],
      extensions: [failing(state)],
    })
    await ana.until(() => ana.in("title").isEditable, "start")
    room.edit(adding(() => line("from bruno")))
    await wait(200)
    const complaints = vi.mocked(console.error).mock.calls.length
    for (const letter of "a title") {
      ana.type(letter, "title")
      await ana.saves()
    }
    expect(complaints).toBeGreaterThan(0)
    expect(console.error).toHaveBeenCalledTimes(complaints)
  })
})

describe("the filter of an app plugin", () => {
  const limit = plugin("limit", {
    filterTransaction: (tr, { doc }) =>
      !tr.docChanged ||
      tr.doc.textContent.length <= Math.max(12, doc.textContent.length - 1),
  })

  test("applies to what is typed, and not to what is already in the room", async () => {
    const extensions = [limit]
    room.edit(typing("0123456789"))
    const ana = await Screen.open(room, "ana", { extensions })
    const bia = await Screen.open(room, "bia", { extensions })
    append(ana, "0123456789", "aaaa")
    bia.run((e) => e.commands.setTextSelection(1))
    bia.type("bbbb")
    await settle(ana, bia)
    expect(room.text).toBe("bb0123456789aa")
    const carla = await Screen.open(room, "carla", { extensions })
    areFine(ana, bia, carla)
    carla.type("c")
    await settle(carla)
    expect([ana.text, bia.text, carla.text]).toEqual(Array(3).fill(room.text))
    expect(room.text).toBe("bb0123456789aa")
  })

  test("does not hold on the screen the text of whoever lost the room, nor that of another field", async () => {
    const keeps = plugin("keeps", {
      filterTransaction: (tr, { doc }) =>
        !tr.docChanged ||
        !doc.textContent.includes("legal notice") ||
        tr.doc.textContent.includes("legal notice"),
    })
    const extensions = [keeps]
    room.edit(typing("legal notice"))
    const ana = await Screen.open(room, "ana", { extensions })
    const bia = await Screen.open(room, "bia", { extensions })
    room.maxFields = 1
    ana.redraw({ fields: [{ field: "notes" }] })
    room.grant("user:bia", "not_found")
    await wait(1_000)
    for (const { editor } of [ana, bia])
      expect(editor.view.dom.textContent).toBe("")
    expect(room.text).toBe("legal notice")
  })
})
