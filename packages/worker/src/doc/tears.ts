import * as Y from "yjs"
import { type Cut, pointsOf } from "./bulk.ts"

const isFirstHalf = (code: number) => code >= 0xd800 && code <= 0xdbff

/**
 * The cuts that split an emoji in half: Yjs puts a replacement character in the place of each
 * half.
 */
export const tearsIn = (cuts: Cut[]): Cut[] =>
  cuts.filter(({ item: { id, content }, clock }) => {
    if (!(content instanceof Y.ContentString)) return false
    return isFirstHalf(content.str.charCodeAt(clock - id.clock - 1))
  })

/** Whether someone who gets these updates also splits the emojis that the room split. */
export function areTold(
  { store }: Y.Doc,
  tears: Cut[],
  updates: Uint8Array[],
): boolean {
  if (!tears.length) return true
  const points = updates.flatMap((u) => [...pointsOf(Y.decodeUpdate(u))])
  const told = new Set(points.map(([client, clock]) => `${client} ${clock}`))
  return tears.every(({ item: { id }, clock }) => {
    // The same edit may have split the text before this one: the half is looked up on the page.
    const half = Y.getItem(store, Y.createID(id.client, clock - 1))
    return half.deleted || told.has(`${id.client} ${clock}`)
  })
}
