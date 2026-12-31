// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import type { Editor } from "@tiptap/core"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { FakeRoom, FIELD } from "./doc-room.ts"
import { adding, block, setUp, tearDown, typing } from "./doc-tab.ts"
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

const pair = async () =>
  [await Screen.open(room, "ana"), await Screen.open(room, "bia")] as const

/** What the room has, with the blocks in view. */
const shape = () => room.doc.getXmlFragment(FIELD).toString()

/** What one did reaches the room and the other. */
async function settle(...screens: Screen[]) {
  for (const screen of screens) await screen.saves()
  await wait(60)
}

const at = (screen: Screen, position: number) =>
  screen.run((e) => e.commands.setTextSelection(position))
const undo = (screen: Screen) => screen.run((e) => e.commands.undo())

/** Puts the cursor at the end of the block with this text, and writes. */
function append(screen: Screen, text: string, more: string) {
  let end = 0
  screen.editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === text)
      end = pos + 1 + node.content.size
  })
  at(screen, end)
  screen.type(more)
}

describe("undo does not delete what the other person wrote", () => {
  test("in the block whose type I changed", async () => {
    room.edit(typing("begin"))
    room.edit(adding(() => block("paragraph", "end")))
    const [ana, bia] = await pair()
    at(ana, 2)
    ana.run((e) => e.commands.setHeading({ level: 1 }))
    await settle(ana)
    append(bia, "begin", ", and more of hers")
    await settle(bia)
    undo(ana)
    await settle(ana, bia)
    expect(room.text.split("\n").sort()).toEqual([
      ...[", and more of hers", "begin", "end"],
    ])
    expect(bia.text).toBe(room.text)
  })

  test("in the list I started, nor in the item that was mine", async () => {
    const [ana, bia] = await pair()
    ana.type("- milk")
    await settle(ana)
    append(bia, "milk", " whole")
    bia.press("Enter", { keyCode: 13 })
    bia.type("bread")
    await settle(bia)
    while (undo(ana));
    await settle(ana, bia)
    for (const text of ["> whole<", ">bread<"]) expect(shape()).toContain(text)
    expect(bia.text).toBe(ana.text)
    expect([ana, bia].every((s) => s.editor.isEditable)).toBe(true)
  })

  test("in the item they put inside mine, which is left without its own line", async () => {
    const [ana, bia] = await pair()
    ana.type("- milk")
    await settle(ana)
    append(bia, "milk", "")
    bia.press("Enter", { keyCode: 13 })
    bia.run((e) => e.commands.sinkListItem("listItem"))
    bia.type("whole")
    await settle(bia)
    expect(shape()).toMatch(/milk<\/paragraph><bulletlist>/i)
    while (undo(ana)) expect(ana.editor.isEditable).toBe(true)
    await settle(ana, bia)
    expect(shape()).toContain(">whole<")
    expect(shape()).not.toContain("milk")
    expect(bia.text).toBe(ana.text)
    for (const screen of [ana, bia]) {
      expect(screen.issues).toEqual([])
      expect(screen.editor.isEditable).toBe(true)
    }
  })

  test.each<[string, (editor: Editor) => boolean]>([
    [
      "turning it into a heading",
      (e) => e.commands.toggleHeading({ level: 1 }),
    ],
    ["turning it into a list", (e) => e.commands.toggleBulletList()],
    ["deleting the block", (e) => e.commands.deleteNode("paragraph")],
  ])("in the line both wrote, after %s and going back", async (_, change) => {
    room.edit(typing(""))
    room.edit(adding(() => block("paragraph", "another line")))
    const [ana, bia] = await pair()
    at(bia, 1)
    bia.type("By Bia. ")
    await settle(bia)
    append(ana, "By Bia. ", "By Ana.")
    await settle(ana)
    bia.history.stopCapturing()
    at(bia, 3)
    bia.run(change)
    await settle(bia)
    undo(bia)
    await settle(bia)
    expect(room.text).toBe("By Bia. By Ana.\nanother line")
    undo(bia)
    await settle(ana, bia)
    expect(room.text).toBe("By Ana.\nanother line")
    bia.run((e) => e.commands.redo())
    await settle(ana, bia)
    expect(room.text).toBe("By Bia. By Ana.\nanother line")
  })
})

test("two people who start the same line without seeing each other repeat nothing later", async () => {
  const [ana, bia] = await pair()
  ana.type("hi")
  ana.run((e) => e.commands.splitBlock())
  await settle(ana)
  expect(bia.editor.state.doc.childCount).toBe(2)
  // Offline, Bia writes in the empty line and reloads. Ana writes in it and closes the tab.
  Object.assign(bia, { ticket: () => Promise.reject(new Error("offline")) })
  bia.wire.cut()
  at(bia, 5)
  bia.type("two")
  await bia.until(() => bia.session?.get().save === "local", "keep")
  bia.leave()
  ana.type("three")
  await ana.saves()
  ana.leave()
  await wait(200)

  const [again, carla] = [
    await Screen.open(room, "bia"),
    await Screen.open(room, "carla"),
  ]
  await settle(again)
  at(again, 5)
  at(carla, 13)
  again.type("B")
  carla.type("C")
  await settle(again, carla)
  const letters = (text = "") => [...text].sort().join("")
  expect(letters(room.text.split("\n")[1])).toBe(letters("twothreeBC"))
})

test("a new line and its text are undone in a single step", async () => {
  const [ana] = await pair()
  ana.type("one")
  ana.history.stopCapturing()
  ana.run((e) => e.commands.splitBlock())
  ana.history.stopCapturing()
  await settle(ana)
  expect(ana.history.undoStack).toHaveLength(2)
  undo(ana)
  await settle(ana)
  expect(shape()).toBe("<paragraph>one</paragraph>")
})

describe("whoever types stays on the same line", () => {
  test("when another person turns it into a heading", async () => {
    const [ana, bia] = await pair()
    bia.type("one line")
    bia.run((e) => e.commands.splitBlock())
    bia.type("the one below")
    at(bia, 4)
    bia.type(" good")
    await settle(bia)
    at(ana, 4)
    ana.run((e) => e.commands.setHeading({ level: 1 }))
    await settle(ana)
    bia.type(" and new")
    await settle(bia)
    expect(room.text).toBe("one good and new line\nthe one below")
  })

  test("with no guess between two equal lines", async () => {
    const [ana, bia] = await pair()
    bia.type("equal")
    bia.run((e) => e.commands.splitBlock())
    bia.type("equal")
    await settle(bia)
    at(bia, 3)
    at(ana, 3)
    const before = bia.editor.state.selection.head
    ana.run((e) => e.commands.setHeading({ level: 1 }))
    await settle(ana)
    expect(room.text).toBe("equal\nequal")
    expect(bia.editor.state.selection.head).toBeGreaterThanOrEqual(before)
  })
})
