// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import type { Editor } from "@tiptap/core"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { FakeRoom, FIELD } from "./doc-room.ts"
import { setUp, tearDown } from "./doc-tab.ts"
import { Screen, wait } from "./tiptap-screen.tsx"

const { reseed, draw, chance, pick } = await vi.hoisted(
  () => import("./seeded.ts"),
)

beforeEach(setUp)
afterEach(async () => {
  cleanup()
  await wait(300)
  await tearDown()
})

const FORMATS: ((editor: Editor) => unknown)[] = [
  (e) => e.commands.toggleHeading({ level: 1 }),
  (e) => e.commands.toggleBulletList(),
  (e) => e.commands.toggleBlockquote(),
  (e) => e.commands.toggleCodeBlock(),
  (e) => e.commands.toggleBold(),
  (e) => e.commands.splitBlock(),
  (e) => e.commands.sinkListItem("listItem"),
  (e) => e.commands.liftListItem("listItem"),
]

// A single character that does not repeat: nothing splits it or takes it for its neighbor.
const FIRST = 0x4e00
const tokensIn = (text: string): string[] => text.match(/[一-俿]/g) ?? []

/** Any place where one can write. */
function land(screen: Screen) {
  const places: number[] = []
  screen.editor.state.doc.descendants((node, at) => {
    if (!node.isTextblock) return
    for (let i = 0; i <= node.content.size; i++) places.push(at + 1 + i)
  })
  screen.run((e) => e.commands.setTextSelection(pick(places)))
}

/** Only the story splits the undo steps: the same pick is the same story on a slow machine. */
async function open(room: FakeRoom, name: string) {
  const screen = await Screen.open(room, name)
  screen.history.captureTimeout = Infinity
  return screen
}

const seeds = Array.from(
  { length: Number(process.env.STORIES ?? 12) },
  (_, i) => i + Number(process.env.FROM ?? 1),
)

test.each(seeds)(
  "whoever formats and undoes does not take what the other person wrote (random pick %i)",
  async (seed) => {
    reseed(seed)
    const room = new FakeRoom("wiki:acme:1")
    const ana = await open(room, "ana")
    const bia = await open(room, "bia")
    const shape = () => room.doc.getXmlFragment(FIELD).toString()
    const theirs: string[] = []
    for (let i = 0; i < 30; i++) {
      if (chance(0.4)) {
        const token = String.fromCodePoint(FIRST + i)
        land(bia)
        bia.type(token)
        theirs.push(token)
      } else if (chance(0.25)) {
        land(ana)
        ana.type("ana ")
      } else if (chance(0.5)) {
        land(ana)
        ana.run(pick(FORMATS))
      } else
        ana.run((e) => (chance(0.75) ? e.commands.undo() : e.commands.redo()))
      if (chance(0.4)) ana.history.stopCapturing()
      for (const screen of [ana, bia]) await screen.saves()
      await wait(60)
      expect([i, ...tokensIn(shape()).sort()]).toEqual([
        i,
        ...theirs.toSorted(),
      ])
      expect(bia.editor.getJSON()).toEqual(ana.editor.getJSON())
      for (const { issues, editor } of [ana, bia])
        expect([issues, editor.isEditable]).toEqual([[], true])
    }
  },
  20_000,
)

// In these random picks the same list, changed by both at the same time, ends up broken.
const BREAKING = [234, 467, 1028, 1037, 1370, 1578]

test.each(BREAKING)(
  "two people editing at the same time do not lock the editor (random pick %i)",
  async (seed) => {
    reseed(seed)
    const room = new FakeRoom("wiki:acme:1")
    const ana = await open(room, "ana")
    const bia = await open(room, "bia")
    for (let i = 0; i < 40; i++) {
      const who = pick([ana, bia])
      // Only one of them mends it, and the other waits for the mend.
      await who.until(() => who.editor.isEditable, `unlock at step ${i}`)
      if (chance(0.5)) {
        land(who)
        who.type(String.fromCodePoint(FIRST + i))
      } else if (chance(0.6)) {
        land(who)
        who.run(pick(FORMATS))
      } else
        who.run((e) => (chance(0.75) ? e.commands.undo() : e.commands.redo()))
      if (chance(0.4)) who.history.stopCapturing()
      if (chance(0.5)) await wait(Math.floor(draw() * 60))
    }
    for (const screen of [ana, bia]) await screen.saves()
    await wait(1_000)
    for (const { editor } of [ana, bia]) expect(editor.isEditable).toBe(true)
    expect(bia.editor.getJSON()).toEqual(ana.editor.getJSON())
    // Unmerged text of what the other deleted is an expected notice.
    const issues = [...ana.issues, ...bia.issues]
    expect(issues.filter(({ source }) => source !== "unmerged")).toEqual([])
  },
  20_000,
)
