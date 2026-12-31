import type { CursorUser } from "@tiptap/y-tiptap"

/** Another person's cursor. The markup and the classes are Tiptap's, so that its styles work. */
export function caretOf({ name, color }: CursorUser): HTMLElement {
  const caret = document.createElement("span")
  caret.className = "collaboration-carets__caret"
  caret.style.borderColor = color
  const label = document.createElement("div")
  label.className = "collaboration-carets__label"
  label.style.backgroundColor = color
  label.textContent = name
  caret.append(label)
  return caret
}
