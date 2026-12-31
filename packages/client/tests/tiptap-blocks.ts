import { expect } from "vitest"
import type * as Y from "yjs"
import { block } from "./doc-tab.ts"
import { type Screen, wait } from "./tiptap-screen.tsx"

export const nest = (name: string, ...kids: Y.XmlElement[]) => {
  const element = block(name)
  element.insert(0, kids)
  return element
}
export const line = (text: string) => block("paragraph", text)

/** A list with a single item, with these blocks in it. */
export const list = (...kids: Y.XmlElement[]) =>
  nest("bulletList", nest("listItem", ...kids))

/** What each one did reaches everyone, and the tab next in line fixes it. */
export async function settle(...screens: Screen[]) {
  for (const screen of screens) await screen.saves()
  await wait(1_000)
  for (const screen of screens) await screen.saves()
}

/** Where the line with this text is. */
export function placeOf(screen: Screen, text: string) {
  let place = { from: 0, to: 0 }
  screen.editor.state.doc.descendants((one, at) => {
    if (one.isTextblock && one.textContent === text)
      place = { from: at, to: at + one.nodeSize }
  })
  return place
}

export const remove = (screen: Screen, text: string) =>
  screen.run((e) => {
    const { from, to } = placeOf(screen, text)
    e.view.dispatch(e.state.tr.delete(from, to))
  })

export const heading = (screen: Screen, text: string) =>
  screen.run((e) => {
    const inside = placeOf(screen, text).from + 1
    return e.chain().setTextSelection(inside).setHeading({ level: 2 }).run()
  })

/** Writes at the end of the line with this text. */
export function append(screen: Screen, text: string, more: string) {
  const end = placeOf(screen, text).to - 1
  screen.run((e) => e.commands.setTextSelection(end))
  screen.type(more)
}

export const areFine = (...screens: Screen[]) => {
  for (const { editor, issues } of screens)
    expect([editor.isEditable, issues]).toEqual([true, []])
}
