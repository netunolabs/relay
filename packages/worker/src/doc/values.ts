import * as Y from "yjs"

const isNested = (v: unknown): v is object =>
  typeof v === "object" && v !== null && !ArrayBuffer.isView(v)

function valuesOf({ content }: Y.Item): unknown[] {
  if (content instanceof Y.ContentAny) return content.arr
  return content instanceof Y.ContentFormat ? [content.value] : []
}

/** How many lists and objects there are in the values of an item, one inside another. */
export function nestedIn(item: Y.Item): number {
  const found = valuesOf(item).filter(isNested)
  // The list grows while it is read.
  for (const value of found)
    for (const inner of Object.values(value))
      if (isNested(inner)) found.push(inner)
  return found.length
}
