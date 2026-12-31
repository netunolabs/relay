import * as Y from "yjs"
import { MAX_LEVELS } from "./change.ts"
import type { Steps } from "./steps.ts"

/** A list on the page: of blocks, of the pieces of a text, or of attributes. */
export type List = Y.AbstractType<unknown>

// A value at the root, or text outside a text, is something nobody could delete in the editor.
function fits({ content, parent, parentSub }: Y.Item): boolean {
  if (content instanceof Y.ContentDeleted) return true
  if (content instanceof Y.ContentAny)
    return parentSub !== null && (parent as List)._item !== null
  if (parentSub !== null) return false
  return content instanceof Y.ContentType
    ? parent instanceof Y.XmlFragment
    : parent instanceof Y.XmlText
}

// Too deep, and deleting a block would overflow the stack.
function isDeep(item: Y.Item): boolean {
  if (!(item.content instanceof Y.ContentType)) return false
  let levels = 1
  let { parent } = item
  while (parent instanceof Y.AbstractType && parent._item) {
    if (++levels > MAX_LEVELS) return true
    parent = parent._item.parent
  }
  return false
}

// The block comes from the left neighbor. With the right one in another block, the text of both
// would vanish when one of them left.
const isBeside = ({ parent, parentSub, right }: Y.Item) =>
  !right || (right.parent === parent && right.parentSub === parentSub)

/** What comes right after, both on the page and in what the same person wrote. */
function nextOf({ id, length, right }: Y.Item): Y.Item | null {
  const isNext =
    right?.id.client === id.client && right.id.clock === id.clock + length
  return isNext ? right : null
}

// An undo can send the right one before the left one. On that screen the item sits after both; kept
// as it came, the page would change on every open.
export function straighten(item: Y.Item, steps: Steps) {
  const { origin, right } = item
  if (!origin || right?.id.client !== origin.client) return
  let last: Y.Item | null = right
  while (last && last.id.clock + last.length <= origin.clock) {
    steps.spend(1)
    last = nextOf(last)
  }
  if (!last || last.id.clock > origin.clock) return
  item.left = last
  item.right = last.right
  item.rightOrigin = last.right?.id ?? null
}

/** Whether the place of an item, with its neighbors already found, is one that the page keeps. */
export const isPlaced = (item: Y.Item): boolean =>
  isBeside(item) && fits(item) && !isDeep(item)

function firstOf({ parent, parentSub }: Y.Item, steps: Steps) {
  if (parentSub === null) return (parent as List)._start
  let first = (parent as List)._map.get(parentSub) ?? null
  for (; first?.left; first = first.left) steps.spend(1)
  return first
}

/**
 * How many items Yjs goes through to reach the place of this one: its own loop, with the same
 * exits.
 */
export function walk(item: Y.Item, store: Y.Doc["store"], steps: Steps) {
  const { id, left, right, origin, rightOrigin } = item
  if (left ? left.right === right : right && !right.left) return 0
  const passed = new Set<Y.Item | Y.GC>()
  let o = left ? left.right : firstOf(item, steps)
  for (; o && o !== right; o = o.right) {
    steps.spend(1)
    passed.add(o)
    if (Y.compareIDs(origin, o.origin)) {
      const goesOn = o.id.client < id.client
      if (!goesOn && Y.compareIDs(rightOrigin, o.rightOrigin)) break
      continue
    }
    if (!o.origin || !passed.has(Y.getItem(store, o.origin))) break
    // Finding which item it came from costs more than passing it, and Yjs looks twice.
    steps.spend(2)
  }
  return passed.size
}
