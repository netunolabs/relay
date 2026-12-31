import {
  type ContentMatch,
  Fragment,
  type Node,
  type NodeType,
  type Schema,
} from "@tiptap/pm/model"
import * as Y from "yjs"

const typeOf = (schema: Schema, one: unknown) =>
  one instanceof Y.XmlElement ? schema.nodes[one.nodeName] : undefined

function elementOf({ type, content }: Node): Y.XmlElement {
  const element = new Y.XmlElement(type.name)
  const kids = content.content.map(elementOf)
  element.insert(0, type.inlineContent ? [new Y.XmlText()] : kids)
  return element
}

/** The empty block, with this one's attributes. Null if one the schema requires is missing. */
function sampleOf(type: NodeType, one: Y.XmlElement): Node | null {
  try {
    return type.create(one.getAttributes())
  } catch {
    return null
  }
}

/** A block with no text and nothing visible: an image's URL is in an attribute. */
function isBlank(schema: Schema, one: unknown): boolean {
  if (one instanceof Y.XmlText) return one.length === 0
  const type = typeOf(schema, one)
  if (!type || type.isLeaf) return false
  const element = one as Y.XmlElement
  const { attrs = {} } = type.spec
  const isPlain = Object.entries(element.getAttributes()).every(
    ([name, value]) => attrs[name]?.default === value,
  )
  return isPlain && element.toArray().every((kid) => isBlank(schema, kid))
}

/** Removing a cell would change the column of the ones after it in the row. */
const isCell = ({ spec }: NodeType) =>
  spec.tableRole === "cell" || spec.tableRole === "header_cell"

function isWhole(schema: Schema, one: Y.XmlElement, type: NodeType): boolean {
  if (type.inlineContent) return true
  let match: ContentMatch | null = type.contentMatch
  for (const kid of one.toArray()) {
    const kind = typeOf(schema, kid)
    match = (kind && match?.matchType(kind)) ?? null
  }
  return !!match?.validEnd
}

/**
 * Adds to each block what the schema requires, like a list item's line. In a full doc, where
 * nothing gets in, it removes the empty block instead.
 */
function complete(schema: Schema, parent: Y.XmlFragment, canAdd: boolean) {
  const type = typeOf(schema, parent) ?? schema.topNodeType
  if (type.inlineContent) return
  let match = type.contentMatch
  let at = 0
  const add = (missing: Fragment) => {
    parent.insert(at, missing.content.map(elementOf))
    at += missing.childCount
    for (const { type } of missing.content)
      match = match.matchType(type) ?? match
  }
  for (const kid of parent.toArray()) {
    const kind = typeOf(schema, kid)
    // What the editor does not know stays as it is, and keeps it locked.
    if (!kind) return
    const element = kid as Y.XmlElement
    const sample = sampleOf(kind, element)
    if (!sample) return
    complete(schema, element, canAdd)
    const isFit = !!match.matchType(kind)
    const missing =
      isFit || !canAdd ? null : match.fillBefore(Fragment.from(sample))
    if (missing) add(missing)
    // Either two people added the same single piece, or there is no way to complete this one.
    else if (!isFit || !isWhole(schema, element, kind)) {
      if (isCell(kind) || !isBlank(schema, element)) return
      parent.delete(at)
      continue
    }
    match = match.matchType(kind) ?? match
    at++
  }
  const rest = canAdd ? match.fillBefore(Fragment.empty, true) : null
  if (rest?.childCount) add(rest)
}

/**
 * Fixes, without removing text, what the schema refuses after two people change the same list at
 * once. Such a block would lock everyone's editor.
 */
export function heal(
  fragment: Y.XmlFragment,
  schema: Schema,
  canAdd = true,
): boolean {
  return !!fragment.doc?.transact(({ changed }) => {
    // An empty field is not a flaw: the room starts it.
    if (fragment.length) complete(schema, fragment, canAdd)
    return changed.size > 0
  }, heal)
}
