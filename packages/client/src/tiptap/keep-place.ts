import type { Node } from "@tiptap/pm/model"
import {
  type EditorState,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state"
import { ySyncPluginKey } from "@tiptap/y-tiptap"

/** Where each block with exactly this text starts. */
function placesOf(doc: Node, text: string): number[] {
  const places: number[] = []
  doc.descendants((node, at) => {
    if (node.isTextblock && node.textContent === text) places.push(at + 1)
  })
  return places
}

/**
 * Turning a paragraph into a heading deletes a block and creates another, and the cursor in it
 * would fall below. It goes back to the only one with the same text.
 */
export function keepPlace(
  trs: readonly Transaction[],
  before: EditorState,
  after: EditorState,
): Transaction | null {
  const isRemote = trs.some((tr) => {
    const change = tr.getMeta(ySyncPluginKey)
    return change?.isChangeOrigin && !change.isUndoRedoOperation
  })
  const { empty, $head } = before.selection
  const text = $head.parent.textContent
  if (!isRemote || !empty || !text || !$head.parent.isTextblock) return null
  if (after.selection.$head.parent.textContent === text) return null
  const [place, ...others] = placesOf(after.doc, text)
  if (place === undefined || others.length) return null
  if (placesOf(before.doc, text).length > 1) return null
  const at = place + $head.parentOffset
  return after.tr.setSelection(TextSelection.create(after.doc, at))
}
