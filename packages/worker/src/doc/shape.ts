import { isName } from "@netunolabs/relay-contract"
import * as Y from "yjs"
import type { Change, Erasure, Struct } from "./change.ts"

const MAX_CLIENT = 2 ** 32 - 1
// Above 2^53 Yjs joins two numbers into one that nobody can read back.
const MAX_CLOCK = 2 ** 40

// Before it is applied, an edit carries the name of the field in the place of the field.
const fieldOf = ({ parent }: Y.Item) =>
  typeof parent === "string" ? (parent as string) : null

const isClient = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_CLIENT

const isSpan = (clock: number, len: number) =>
  Number.isSafeInteger(clock) &&
  Number.isSafeInteger(len) &&
  clock >= 0 &&
  len > 0 &&
  clock + len <= MAX_CLOCK

const isSound = (id: unknown) =>
  !(id instanceof Y.ID) || (isClient(id.client) && isSpan(id.clock, 1))

function isPlain(s: Struct): boolean {
  if (!isClient(s.id.client) || !isSpan(s.id.clock, s.length)) return false
  if (!(s instanceof Y.Item)) return true
  if (![s.origin, s.rightOrigin, s.parent].every(isSound)) return false
  const field = fieldOf(s)
  return field === null || (isName(field) && s.parentSub === null)
}

// A live value in the middle of others would make Yjs throw when its block left.
function isAlone(s: Struct, ds: Erasure): boolean {
  if (!(s instanceof Y.Item && s.content instanceof Y.ContentAny)) return true
  if (s.length === 1) return true
  const { client, clock } = s.id
  return s.content.arr.every((_, i) =>
    Y.isDeleted(ds, Y.createID(client, clock + i)),
  )
}

// Out of order, a deleted range would repeat until it froze the room.
export function isShaped({ structs, ds }: Change): boolean {
  if (!structs.every((s) => isPlain(s) && isAlone(s, ds))) return false
  return [...ds.clients].every(([client, ranges]) => {
    let end = 0
    return ranges.every(({ clock, len }) => {
      const sorted = clock >= end && isSpan(clock, len)
      end = clock + len
      return sorted && isClient(client)
    })
  })
}

/** The fields this edit puts something in. */
export const namesIn = ({ structs }: Change): string[] =>
  structs.flatMap((s) => (s instanceof Y.Item && fieldOf(s)) || [])

/** Whether the document, with this edit, has everything the edit depends on. */
export function isWhole(doc: Y.Doc, { structs, ds }: Change): boolean {
  const reach = new Map<number, number>()
  const known = (client: number) =>
    reach.get(client) ?? Y.getState(doc.store, client)
  for (const s of structs) {
    const { client, clock } = s.id
    if (s instanceof Y.Skip || clock > known(client)) return false
    reach.set(client, clock + s.length)
  }
  const has = (id: unknown) =>
    !(id instanceof Y.ID) || id.clock < known(id.client)
  const linked = structs.every(
    (s) =>
      !(s instanceof Y.Item) ||
      (has(s.origin) && has(s.rightOrigin) && has(s.parent)),
  )
  return (
    linked &&
    [...ds.clients].every(([client, ranges]) =>
      ranges.every(({ clock, len }) => clock + len <= known(client)),
    )
  )
}
