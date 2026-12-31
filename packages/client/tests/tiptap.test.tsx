// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react"
import type { Editor } from "@tiptap/core"
import { BubbleMenuPlugin } from "@tiptap/extension-bubble-menu"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { ySyncPluginKey } from "@tiptap/y-tiptap"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import * as Y from "yjs"
import { RelayProvider, RelayRoom } from "../src/react/index.ts"
import { useDocExtension } from "../src/tiptap/index.ts"
import { FakeRoom, FIELD, Wire } from "./doc-room.ts"
import {
  adding,
  block,
  bodyOf,
  replacing,
  setUp,
  tearDown,
  typing,
} from "./doc-tab.ts"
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

const blocksIn = (doc: Y.Doc, field = FIELD) =>
  bodyOf(doc, field)
    .toArray()
    .map((b) => (b instanceof Y.XmlElement ? b.nodeName : "?"))

/** The room refuses the next edit: the tab sets the text aside and starts over. */
async function startOver(screen: Screen) {
  // Someone's answer to the room's request may still be on the way.
  await wait(50)
  const { doc } = screen
  room.refuse = () => {
    room.refuse = null
    return "shape"
  }
  screen.type("?")
  await screen.until(
    () => screen.session?.get().doc !== doc,
    "leave the old one",
  )
  await screen.until(() => screen.editor.isEditable, "start over")
  expect(screen.doc).not.toBe(doc)
}

function Broken() {
  useDocExtension("título")
  return null
}

const attribute = ({ view }: Editor) => view.dom.getAttribute("contenteditable")

test("two people write in the same field, also in the one with the default name", async () => {
  const ana = await Screen.open(room, "ana", { fields: [{}] })
  const bia = await Screen.open(room, "bia", { fields: [{}] })
  ana.type("tide")
  await bia.sees("tide")
  bia.type("a ")
  await ana.sees("a tide")
  expect(room.textIn("default")).toBe("a tide")
  room.edit(typing("!", "default"), "user:bot", "default")
  await ana.sees("a tide!")
  await bia.sees("a tide!")
})

describe("the lock", () => {
  test("lets nothing in before the seed arrives, and the field starts with a single block", async () => {
    const plant = room.plant.bind(room)
    room.plant = () => {}
    const ana = new Screen(room, "ana")
    expect(ana.editor.isEditable).toBe(false)
    expect(attribute(ana.editor)).toBe("false")
    ana.type("early")
    await ana.until(() => ana.session?.get().status.phase === "live", "enter")
    await wait(100)
    ana.type("too much")
    ana.run((editor) => editor.commands.insertContent("<h1>nothing</h1>"))
    ana.run((editor) => editor.commands.setContent("<p>nothing</p>"))
    expect(ana.editor.isEditable).toBe(false)
    expect(ana.text).toBe("")
    expect(blocksIn(ana.doc)).toEqual([])

    plant(FIELD, "heading")
    await ana.until(() => ana.editor.isEditable, "start")
    expect(attribute(ana.editor)).toBe("true")
    ana.type("now")
    await ana.saves()
    expect(blocksIn(room.doc)[0]).toBe("heading")
    expect(room.text.trim()).toBe("now")
    expect(room.log.filter(({ person }) => person !== "user:ana")).toHaveLength(
      1,
    )
  })

  test("opens a field with the block the editor asks for", async () => {
    const fields = [{ field: "title", seed: "heading" }]
    const ana = await Screen.open(room, "ana", { fields })
    expect(ana.editor.state.doc.firstChild?.type.name).toBe("heading")
  })

  test("stays on a field that does not fit in the doc", async () => {
    room.edit(typing("full", "other"), "user:bot", "other")
    room.maxFields = 1
    const ana = new Screen(room, "ana")
    await ana.until(() => ana.issues.length, "the refusal")
    expect(ana.issues).toEqual([
      { source: "field", field: FIELD, code: "limited" },
    ])
    ana.type("nothing")
    expect(ana.text).toBe("")
    expect(ana.editor.isEditable).toBe(false)
  })

  test("closes at once for whoever becomes read-only, and opens when they can write again", async () => {
    const ana = await Screen.open(room, "ana")
    const { editor } = ana
    ana.type("before")
    await ana.saves()
    let seen: boolean[] = []
    editor.on("transaction", () => seen.push(editor.isEditable))

    room.grant("user:ana", "read")
    await ana.until(() => !editor.isEditable, "lock")
    expect(attribute(editor)).toBe("false")
    expect(seen).toEqual([false])
    ana.type("nothing")
    expect(ana.text).toBe("before")
    room.edit(typing(" and after"))
    await ana.sees("before and after")

    seen = []
    room.grant("user:ana", "write")
    await ana.until(() => editor.isEditable, "unlock")
    expect(attribute(editor)).toBe("true")
    expect(seen).toEqual([true])
    expect(ana.editor).toBe(editor)
    ana.run((e) => e.commands.insertContentAt(1, "and "))
    await ana.saves()
    expect(room.text).toBe("and before and after")
  })

  test("closes for whoever loses access, and the same editor comes back when access does", async () => {
    const ana = await Screen.open(room, "ana")
    const { editor, session } = ana
    ana.type("before")
    await ana.saves()
    room.grant("user:ana", "not_found")
    await ana.until(() => !editor.isEditable, "lock")
    await wait(500)
    room.edit(typing(" and after"))
    room.access.set("user:ana", "write")
    act(() => ana.client?.retry())
    await ana.until(() => editor.isEditable, "unlock")
    await ana.sees("before and after")
    expect(ana.editor).toBe(editor)
    expect(ana.session).toBe(session)
    ana.run((e) => e.commands.insertContentAt(1, "and "))
    await ana.saves()
    expect(room.text).toBe("and before and after")
  })

  test.each(["signed_out", "not_found", "disabled"] as const)(
    "also takes the text off the screen after %s",
    async (reason) => {
      const ana = await Screen.open(room, "ana")
      ana.type("secret")
      await ana.saves()
      if (reason !== "signed_out") room.shut(reason)
      else {
        const other = await Screen.open(room, "ana")
        await act(async () => other.client?.signOut())
      }
      const status = { phase: "closed", reason }
      await ana.until(
        () => ana.session?.get().status.phase === "closed",
        "close",
      )
      expect(ana.session?.get()).toMatchObject({ doc: null, status })
      expect(ana.editor.view.dom.textContent).toBe("")
    },
  )

  test("leaves what is dragged into a locked editor, or into a full doc, where it was", async () => {
    const fields = [{ field: FIELD }, { field: "notes" }]
    const ana = await Screen.open(room, "ana", { fields })
    await ana.until(() => ana.in("notes").isEditable, "start")
    ana.type("this is important")
    await ana.saves()
    const [from, to] = [ana.in(FIELD).view, ana.in("notes").view]
    for (const view of [from, to])
      vi.spyOn(view, "posAtCoords").mockReturnValue({
        ...{ pos: 1, inside: 0, affinity: 0 },
      })
    const text = "this is important"
    const dataTransfer = {
      ...{ files: [], types: ["text/html"], setData() {}, clearData() {} },
      getData: (kind: string) =>
        kind === "text/html" ? `<p>${text}</p>` : text,
    }
    const fire = (dom: Element | null, type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, { dataTransfer, clientX: 1, clientY: 1 })
      act(() => void dom?.dispatchEvent(event))
      return event
    }
    const drag = async () => {
      ana.run((e) => e.commands.setTextSelection({ from: 1, to: 18 }))
      fire(from.dom.querySelector("p"), "dragstart")
      const dropped = fire(to.dom, "drop")
      await wait(100)
      await ana.saves()
      return dropped
    }
    room.setBlocked("full")
    await ana.until(() => ana.session?.get().blocked, "fill up")
    expect((await drag()).defaultPrevented).toBe(true)
    expect([room.text, room.textIn("notes")]).toEqual([text, ""])

    room.setBlocked(null)
    await ana.until(() => !ana.session?.get().blocked, "make space")
    room.edit(
      adding(() => block("mystery"), "notes"),
      "user:bot",
      "notes",
    )
    await ana.until(() => !ana.in("notes").isEditable, "lock")
    expect((await drag()).defaultPrevented).toBe(true)
    expect(room.text).toBe(text)

    room.edit((doc) => bodyOf(doc, "notes").delete(1), "user:bot", "notes")
    await ana.until(() => ana.in("notes").isEditable, "unlock")
    await drag()
    expect([room.text, room.textIn("notes")]).toEqual(["", text])
  })

  test("shows a read-only person the empty field, and what someone writes in it", async () => {
    room.access.set("user:lia", "read")
    const lia = new Screen(room, "lia")
    await lia.until(
      () => lia.session?.get().status.phase === "readonly",
      "enter",
    )
    expect(lia.editor.isEditable).toBe(false)
    const ana = await Screen.open(room, "ana")
    ana.type("hi")
    await lia.sees("hi")
    expect(lia.editor.isEditable).toBe(false)
    expect(lia.wires).toHaveLength(1)
  })

  test("in a full doc lets in only what shrinks: characters, marks and attributes", async () => {
    room.edit(replacing("my header"))
    const ana = await Screen.open(room, "ana")
    const { editor } = ana
    await ana.saves()
    room.setBlocked("full")
    await ana.until(() => ana.session?.get().blocked === "full", "fill up")
    expect(editor.isEditable).toBe(true)
    const before = editor.getJSON()

    ana.type("x")
    const whole = { from: 1, to: 10 }
    ana.run((e) => e.chain().setTextSelection(whole).toggleBold().run())
    ana.run((e) => e.commands.updateAttributes("heading", { level: 3 }))
    ana.run(({ view }) =>
      view.dispatch(view.state.tr.setNodeAttribute(0, "level", 3)),
    )
    ana.run((e) => e.chain().setTextSelection(3).splitBlock().run())
    ana.run((e) => e.chain().setTextSelection(3).setParagraph().run())
    ana.run((e) => e.commands.insertContent("<hr>"))
    expect(editor.getJSON()).toEqual(before)

    ana.run((e) => e.commands.deleteRange({ from: 1, to: 4 }))
    await ana.saves()
    expect(room.text.trim()).toBe("header")
    room.setBlocked(null)
    await ana.until(() => !ana.session?.get().blocked, "make space")
    ana.run((e) => e.chain().setTextSelection(whole).toggleBold().run())
    expect(editor.getHTML()).toContain("<strong>header</strong>")
  })

  test("keeps the app's own lock, also when this one is open", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("hi")
    ana.run((e) => e.setEditable(false))
    ana.redraw()
    await wait(20)
    expect(ana.editor.isEditable).toBe(false)
    expect(ana.run((e) => e.commands.undo())).toBe(false)
    ana.run((e) => e.setEditable(true))
    expect(ana.editor.isEditable).toBe(true)
  })

  test("does not stay forever after a render with the editor locked", async () => {
    const ana = new Screen(room, "ana")
    ana.redraw()
    await wait(5)
    ana.redraw()
    await ana.until(() => ana.editor.isEditable, "unlock")
    ana.type("hi")
    expect(ana.text).toBe("hi")
    expect(ana.born).toHaveLength(1)
  })
})

describe("undo", () => {
  test("takes back only what this person did, and redoes it", async () => {
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    ana.type("from Ana")
    await bia.sees("from Ana")
    room.edit(typing(" and the robot"))
    await ana.sees("from Ana and the robot")
    expect(ana.editor.can().undo()).toBe(true)
    expect(ana.editor.can().redo()).toBe(false)
    expect(bia.editor.can().undo()).toBe(false)
    expect(bia.run((e) => e.commands.undo())).toBe(false)
    expect(bia.run((e) => e.commands.redo())).toBe(false)

    expect(ana.run((e) => e.commands.undo())).toBe(true)
    await bia.sees(" and the robot")
    expect(ana.text).toBe(" and the robot")
    expect(ana.run((e) => e.commands.undo())).toBe(false)
    expect(ana.run((e) => e.chain().redo().run())).toBe(true)
    await bia.sees("from Ana and the robot")
    expect(room.text).toBe("from Ana and the robot")
  })

  test("works with the shortcuts, which keep the key from reaching the browser", async () => {
    const ana = await Screen.open(room, "ana")
    expect(ana.press("z", { ctrlKey: true }).defaultPrevented).toBe(true)
    ana.type("hi")
    for (const redo of [
      { key: "Z", keyCode: 90, ctrlKey: true, shiftKey: true },
      { key: "y", keyCode: 89, ctrlKey: true },
    ]) {
      const undone = ana.press("z", { ctrlKey: true })
      expect(undone.defaultPrevented).toBe(true)
      expect(ana.text).toBe("")
      expect(ana.press(redo.key, redo).defaultPrevented).toBe(true)
      expect(ana.text).toBe("hi")
    }
  })

  test("works from the browser menu or the phone gesture, with the same history", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("hi")
    const ask = (inputType: string) => {
      const how = { inputType, bubbles: true, cancelable: true }
      const event = new InputEvent("beforeinput", how)
      act(() => void ana.editor.view.dom.dispatchEvent(event))
      return event.defaultPrevented
    }
    expect(ask("historyUndo")).toBe(true)
    expect(ana.text).toBe("")
    expect(ask("historyRedo")).toBe(true)
    expect(ana.text).toBe("hi")
    expect(ask("insertText")).toBe(false)
  })

  test("does not touch the history in a locked editor or a full doc", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("hi")
    ana.type("!")
    ana.run((e) => e.commands.undo())
    expect(ana.text).toBe("")
    ana.run((e) => e.commands.redo())
    await wait(600)
    ana.type("?")
    ana.run((e) => e.commands.undo())
    expect(ana.text).toBe("hi!")
    await ana.saves()
    const { history } = ana
    const { undoStack, redoStack } = history
    const before = [undoStack.length, redoStack.length]
    expect(before).toEqual([1, 1])
    const touched = [vi.spyOn(history, "undo"), vi.spyOn(history, "redo")]
    const refuses = () => {
      expect(ana.editor.can().undo()).toBe(false)
      expect(ana.editor.can().redo()).toBe(false)
      expect(ana.run((e) => e.commands.undo())).toBe(false)
      expect(ana.run((e) => e.commands.redo())).toBe(false)
      ana.press("z", { ctrlKey: true })
      expect(ana.text).toBe("hi!")
      expect([undoStack.length, redoStack.length]).toEqual(before)
    }

    room.setBlocked("day")
    await ana.until(() => ana.session?.get().blocked, "fill up")
    refuses()
    room.setBlocked(null)
    await ana.until(() => !ana.session?.get().blocked, "make space")
    room.grant("user:ana", "read")
    await ana.until(() => !ana.editor.isEditable, "lock")
    refuses()
    for (const spy of touched) expect(spy).not.toHaveBeenCalled()

    room.grant("user:ana", "write")
    await ana.until(() => ana.editor.isEditable, "unlock")
    expect(ana.run((e) => e.commands.undo())).toBe(true)
    expect(ana.text).toBe("")
  })

  test("survives a menu that comes and goes later, also after a restart", async () => {
    const ana = await Screen.open(room, "ana")
    const element = document.createElement("div")
    const menu = (editor: Editor) =>
      BubbleMenuPlugin({ pluginKey: "menu", editor, element })
    const other = new Plugin({ key: new PluginKey("other") })
    const survives = () => {
      ana.type("one")
      const { history } = ana
      ana.run((e) => e.registerPlugin(menu(e)))
      ana.run((e) => e.registerPlugin(other))
      ana.run((e) => e.unregisterPlugin("menu"))
      ana.run((e) => e.unregisterPlugin("other"))
      expect(ana.history).toBe(history)
      history.stopCapturing()
      ana.type(" two")
      expect(ana.text).toBe("one two")
      ana.run((e) => e.commands.undo())
      expect(ana.text).toBe("one")
      ana.run((e) => e.registerPlugin(other))
      ana.run((e) => e.commands.undo())
      expect(ana.text).toBe("")
      ana.run((e) => e.commands.redo())
      ana.run((e) => e.unregisterPlugin("other"))
      ana.run((e) => e.commands.redo())
      expect(ana.text).toBe("one two")
      ana.run((e) => e.commands.undo())
      ana.run((e) => e.commands.undo())
      expect(ana.text).toBe("")
    }
    survives()
    await ana.saves()
    ana.run((e) => e.registerPlugin(menu(e)))
    await startOver(ana)
    ana.run((e) => e.unregisterPlugin("menu"))
    survives()
    await ana.saves()
    expect(room.text).toBe("")
  })

  test("does not cross a restart to delete what the others wrote", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("from Ana")
    await ana.saves()
    room.edit(typing(" and the robot"))
    await ana.sees("from Ana and the robot")
    await startOver(ana)
    expect(ana.text).toBe("from Ana and the robot")
    expect(ana.editor.can().undo()).toBe(false)
    expect(ana.run((e) => e.commands.undo())).toBe(false)
    ana.type("!")
    ana.run((e) => e.commands.undo())
    await ana.saves()
    expect(room.text).toBe("from Ana and the robot")
  })

  test("right after an input rule, takes back only the rule", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("# ")
    expect(ana.editor.isActive("heading")).toBe(true)
    ana.run((e) => e.commands.undo())
    expect(ana.editor.isActive("heading")).toBe(false)
    expect(ana.text).toBe("# ")
  })
})

describe("a restart", () => {
  test("swaps the document in the same editor, without losing focus or making the text blink", async () => {
    const ana = await Screen.open(room, "ana")
    const { editor, doc } = ana
    ana.run((e) => e.view.focus())
    ana.type("stay")
    await ana.saves()
    const seen = new Set<string>()
    editor.on("transaction", () => seen.add(editor.getText()))
    await startOver(ana)
    expect(ana.editor).toBe(editor)
    expect(ana.born).toEqual([editor])
    expect(ySyncPluginKey.getState(editor.state)?.doc).toBe(ana.doc)
    expect(seen).toEqual(new Set(["stay?", "stay"]))
    expect(editor.view.hasFocus()).toBe(true)
    // The cursor was after what left: it goes back inside the block.
    ana.type("!")
    await ana.saves()
    expect(room.text).toBe("stay!")
    expect(blocksIn(room.doc)).toEqual(["paragraph"])
    expect(bodyOf(doc).toString()).not.toContain("!")
  })

  test("locks the editor midway, and nothing typed is lost in a loose editor", async () => {
    const ana = await Screen.open(room, "ana")
    room.refuse = () => "shape"
    ana.type("does not go in")
    const { doc } = ana
    await ana.until(() => !ana.editor.isEditable, "lock")
    ana.type(" nor this")
    expect(ana.text).not.toContain("nor this")
    room.refuse = null
    await ana.until(() => ana.editor.isEditable, "start over")
    expect(ana.doc).not.toBe(doc)
    expect(ana.text).toBe("")
    expect(ana.session?.get().unmerged[0]?.text).toBe("does not go in")
  })

  test("gives back the focus the browser took from the locked editor", async () => {
    const ana = await Screen.open(room, "ana")
    const { view } = ana.editor
    ana.run((e) => e.view.focus())
    room.grant("user:ana", "read")
    await ana.until(() => !ana.editor.isEditable, "lock")
    view.dom.blur()
    expect(document.activeElement).toBe(document.body)
    room.grant("user:ana", "write")
    await ana.until(() => ana.editor.isEditable, "unlock")
    expect(view.hasFocus()).toBe(true)
  })

  test("leaves the focus where it went in the meantime", async () => {
    const ana = await Screen.open(room, "ana")
    ana.run((e) => e.view.focus())
    const input = document.body.appendChild(document.createElement("input"))
    room.grant("user:ana", "read")
    await ana.until(() => !ana.editor.isEditable, "lock")
    input.focus()
    room.grant("user:ana", "write")
    await ana.until(() => ana.editor.isEditable, "unlock")
    expect(document.activeElement).toBe(input)
    input.blur()
    room.grant("user:ana", "read")
    await ana.until(() => !ana.editor.isEditable, "lock")
    room.grant("user:ana", "write")
    await ana.until(() => ana.editor.isEditable, "unlock")
    expect(document.activeElement).toBe(document.body)
    input.remove()
  })
})

describe("the cursors", () => {
  const focusAt = (screen: Screen, field: string, at = 1) =>
    screen.run((editor) => {
      editor.view.focus()
      editor.commands.setTextSelection(at)
    }, field)

  test("show the name and color of each person, only in the field they are in", async () => {
    const fields = [
      { field: FIELD, color: "#112233" },
      { field: "notes", color: "#112233" },
    ]
    const ana = await Screen.open(room, "ana", { fields })
    const bia = await Screen.open(room, "bia", {
      fields: [{ field: FIELD }, { field: "notes" }],
    })
    await ana.until(() => ana.in("notes").isEditable, "start")
    ana.type("words")
    await bia.sees("words")
    focusAt(ana, FIELD, 3)
    await bia.until(() => bia.carets().length, "see the cursor")
    expect(bia.carets()).toEqual([{ name: "ana", color: "rgb(17, 34, 51)" }])
    expect(bia.carets("notes")).toEqual([])
    expect(ana.carets()).toEqual([])

    focusAt(ana, "notes")
    await bia.until(() => bia.carets("notes").length, "change field")
    expect(bia.carets()).toEqual([])
    ana.leave()
    await bia.until(() => !bia.carets("notes").length, "leave")
  })

  test("use the same color for a person every time, when no valid one is given", async () => {
    const bia = await Screen.open(room, "bia")
    const colors: string[] = []
    for (const color of [undefined, "red", "#abc", "url(x)"]) {
      const ana = await Screen.open(room, "ana", {
        fields: [{ field: FIELD, color }],
      })
      focusAt(ana, FIELD)
      await bia.until(() => bia.carets().length, "see the cursor")
      colors.push(bia.carets()[0]?.color ?? "")
      const { kit } = [...room.lines.values()].at(-1) ?? {}
      const { cursor } = kit as { cursor: { color: string } }
      expect(cursor.color).toMatch(/^#[0-9a-f]{6}$/)
      ana.leave()
      await bia.until(() => !bia.carets().length, "leave")
    }
    expect(new Set(colors).size).toBe(1)
    const carla = await Screen.open(room, "carla")
    focusAt(carla, FIELD)
    await bia.until(() => bia.carets().length, "see carla")
    expect(bia.carets()[0]?.color).not.toBe(colors[0])
  })

  test("change color without creating anything again", async () => {
    const field = FIELD
    const ana = await Screen.open(room, "ana", {
      fields: [{ field, color: "#112233" }],
    })
    const bia = await Screen.open(room, "bia")
    focusAt(ana, FIELD)
    await bia.until(() => bia.carets().length, "see the cursor")
    ana.redraw({ fields: [{ field, color: "#445566" }] })
    const said = () => JSON.stringify([...room.lines.values()])
    await bia.until(() => said().includes("#445566"), "change color")
    expect(said()).not.toContain("#112233")
    expect(ana.born).toHaveLength(1)
    expect(ana.wires).toHaveLength(1)
  })

  test("are still there after a restart on both sides", async () => {
    const ana = await Screen.open(room, "ana")
    const bia = await Screen.open(room, "bia")
    focusAt(ana, FIELD)
    await bia.until(() => bia.carets().length, "see the cursor")
    await startOver(bia)
    await bia.until(() => bia.carets().length === 1, "see it again")
    await startOver(ana)
    await bia.until(
      () => bia.carets().length === 1,
      "see the one that started over",
    )
  })
})

describe("a block the schema does not know", () => {
  const strange = () => block("mystery", "secret")

  test("locks the editor and warns, without deleting any of the text", async () => {
    room.edit(typing("before"))
    room.edit(adding(strange))
    const ana = new Screen(room, "ana")
    await ana.until(() => ana.issues.length, "warn")
    expect(ana.issues).toEqual([
      {
        ...{ source: "field", field: FIELD, code: "invalid_content" },
        detail: expect.any(Error),
      },
    ])
    expect(ana.editor.isEditable).toBe(false)
    expect(ana.text).toBe("before")
    ana.type("NOT")
    ana.run((e) => e.commands.clearContent())
    ana.run((e) => e.registerPlugin(new Plugin({})))
    await wait(200)
    expect(blocksIn(room.doc)).toEqual(["paragraph", "mystery"])
    expect(blocksIn(ana.doc)).toEqual(["paragraph", "mystery"])
    expect(ana.issues).toHaveLength(1)

    room.edit((doc) => bodyOf(doc).delete(1, 1))
    await ana.until(() => ana.editor.isEditable, "unlock")
    ana.type("and ")
    await ana.saves()
    expect(room.text).toBe("and before")
  })

  test("does the same when it arrives midway, and undo does not take it along", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("hi")
    await ana.saves()
    room.edit(adding(strange))
    await ana.until(() => ana.issues.length, "warn")
    expect(ana.editor.isEditable).toBe(false)
    expect(ana.editor.can().undo()).toBe(false)
    expect(ana.run((e) => e.commands.undo())).toBe(false)
    expect(ana.history.undoStack).toHaveLength(1)
    expect(room.text).toBe("hi\nsecret")
  })

  test("does the same when it arrives after the field became empty", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("gone")
    await ana.saves()
    const { plant } = room
    room.plant = () => {}
    room.edit((doc) => bodyOf(doc).delete(0, bodyOf(doc).length))
    await wait(50)
    expect(ana.issues).toEqual([])
    room.edit(adding(strange))
    await ana.until(() => ana.issues.length, "warn")
    expect(ana.editor.isEditable).toBe(false)
    room.edit(adding(strange))
    await wait(50)
    expect(ana.issues.map(({ code }) => code)).toEqual(["invalid_content"])
    room.plant = plant
  })

  test("does the same when it is a mark", async () => {
    room.edit((doc) => {
      const text = new Y.XmlText("shines")
      text.format(0, 3, { neon: {} })
      const line = new Y.XmlElement("paragraph")
      line.insert(0, [text])
      bodyOf(doc).push([line])
    })
    const ana = new Screen(room, "ana")
    await ana.until(() => ana.issues.length, "warn")
    ana.type("NOT")
    await wait(200)
    const line = bodyOf(room.doc).get(1) as Y.XmlElement
    expect((line.get(0) as Y.XmlText).toDelta()[0]).toEqual({
      insert: "shi",
      attributes: { neon: {} },
    })
  })

  test("is not reported when the field is only empty: it starts again", async () => {
    const ana = await Screen.open(room, "ana")
    ana.type("gone")
    await ana.saves()
    room.edit((doc) => bodyOf(doc).delete(0, bodyOf(doc).length))
    await ana.until(() => ana.text === "", "empty")
    await ana.until(() => ana.editor.isEditable, "start")
    expect(ana.issues).toEqual([])
    ana.type("back")
    await ana.saves()
    expect(room.text).toBe("back")
  })
})

describe("in React", () => {
  test("strict mode creates two editors, one dies, and nothing opens twice", async () => {
    const ana = await Screen.open(room, "ana", { strict: true })
    expect(ana.born).toHaveLength(2)
    expect(ana.born.filter((e) => !e.isDestroyed)).toEqual([ana.editor])
    expect(ana.wires).toHaveLength(1)
    expect(ana.wire.openings).toHaveLength(1)
    expect(ana.asked).toBe(1)
    ana.type("hi")
    await ana.saves()
    expect(blocksIn(room.doc)).toEqual(["paragraph"])
    ana.run((e) => e.commands.undo())
    expect(ana.text).toBe("")

    // With the doc already open, both attach to it before one dies.
    ana.redraw({ fields: [{ field: FIELD }, { field: "notes" }] })
    await ana.until(() => ana.in("notes").isEditable, "start")
    ana.type("note", "notes")
    await ana.saves()
    expect(room.textIn("notes")).toBe("note")
    expect(blocksIn(room.doc, "notes")).toEqual(["paragraph"])
  })

  test("two fields on the same screen each have their own undo", async () => {
    const fields = [{ field: "title", seed: "heading" }, { field: FIELD }]
    const ana = await Screen.open(room, "ana", { fields })
    await ana.until(() => ana.in(FIELD).isEditable, "start")
    expect(ana.wires).toHaveLength(1)
    ana.type("Tides", "title")
    ana.type("the text", FIELD)
    ana.type("!", "title")
    ana.run((e) => e.commands.undo(), FIELD)
    expect(ana.in(FIELD).getText()).toBe("")
    expect(ana.in("title").getText().trim()).toBe("Tides!")
    ana.run((e) => e.commands.undo(), "title")
    ana.run((e) => e.commands.redo(), FIELD)
    await ana.saves()
    expect(room.textIn("title").trim()).toBe("")
    expect(room.text).toBe("the text")
  })

  test("the editor's `autofocus` waits for the field to open, and takes focus from nobody", async () => {
    const ana = await Screen.open(room, "ana", { autofocus: "end" })
    await ana.until(() => ana.editor.view.hasFocus(), "get the focus")
    ana.leave()

    const input = document.body.appendChild(document.createElement("input"))
    input.focus()
    const bia = await Screen.open(room, "bia", { autofocus: "end" })
    await wait(50)
    expect(document.activeElement).toBe(input)
    input.remove()
    expect(bia.editor.view.hasFocus()).toBe(false)
  })

  test("the extension is always the same, and the field changes in the same editor", async () => {
    const ana = await Screen.open(room, "ana")
    const { editor } = ana
    ana.type("from the body")
    await ana.saves()
    room.edit(typing("from the notes", "notes"), "user:bot", "notes")
    ana.redraw({ fields: [{ field: "notes" }] })
    await ana.until(() => ana.editor.isEditable, "change")
    expect(ana.editor).toBe(editor)
    expect(ana.text).toBe("from the notes")
    ana.run((e) => e.commands.undo())
    ana.type("inside ")
    await ana.saves()
    expect(room.textIn("notes")).toBe("inside from the notes")
    expect(room.text).toBe("from the body")
    expect([...(ana.session?.get().fields.keys() ?? [])]).toEqual(["notes"])
  })

  test("another room in the same editor does not show the text of the one before", async () => {
    const other = new FakeRoom("wiki:acme:2")
    const ana = await Screen.open(room, "ana")
    ana.type("from the first")
    await ana.saves()
    ana.redraw({}, other)
    expect(ana.text).toBe("")
    expect(ana.editor.isEditable).toBe(false)
    await ana.until(() => ana.editor.isEditable, "enter the other")
    ana.type("from the second")
    await ana.saves()
    expect(other.text).toBe("from the second")
    expect(room.text).toBe("from the first")
    expect(ana.born).toHaveLength(1)
  })

  test("an invalid name, such as one with an accent, is an error at once", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const ticket = () => new Promise<never>(() => {})
    expect(() =>
      render(
        <RelayProvider person="user:ana" ticket={ticket}>
          <RelayRoom id={room.name}>
            <Broken />
          </RelayRoom>
        </RelayProvider>,
      ),
    ).toThrow("título")
  })
})

test("an editor that leaves the screen leaves nobody listening", async () => {
  const count = (emitter: { _observers: Map<string, Set<unknown>> }) =>
    [...emitter._observers].map(([name, all]) => `${name}:${all.size}`).sort()
  const fields = [{ field: FIELD }, { field: "notes" }]
  const ana = await Screen.open(room, "ana", { fields: [{ field: FIELD }] })
  const { doc, session, inside } = ana
  const provider = session?.get().provider
  if (!provider || !session || !inside) throw new Error("not open")
  const body = doc.getXmlFragment("notes")
  const awareness = provider.awareness("notes")
  const seen = () => [count(doc), count(awareness), body._dEH.l.length]
  const before = seen()

  ana.redraw({ fields })
  await ana.until(() => ana.in("notes").isEditable, "start")
  const editor = ana.in("notes")
  ana.run((e) => e.registerPlugin(new Plugin({})), "notes")
  ana.run((e) => e.view.focus(), "notes")
  ana.type("hi", "notes")
  await wait(100)
  expect(
    inside.presence.peers.get(inside.presence.me ?? "")?.kit.cursor,
  ).toMatchObject({ field: "notes" })
  const { undoManager } = editor.state["y-undo$" as never] as {
    undoManager: Y.UndoManager
  }
  expect(seen()).not.toEqual(before)

  ana.redraw({ fields: [{ field: FIELD }] })
  await wait(100)
  expect(editor.isDestroyed).toBe(true)
  expect(seen()).toEqual(before)
  expect(undoManager._observers.size).toBe(0)
  expect([...session.get().fields.keys()]).toEqual([FIELD])
  expect(
    inside.presence.peers.get(inside.presence.me ?? "")?.kit.cursor,
  ).toBeNull()

  ana.leave()
  await wait(200)
  expect(room.lines.size).toBe(0)
  expect(Wire.all).toHaveLength(1)
})
