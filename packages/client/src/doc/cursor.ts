import { isName } from "@netunolabs/relay-contract"

interface Id {
  client: number
  clock: number
}

/** A Yjs relative position, in JSON. */
export interface Point {
  type: Id | null
  tname: string | null
  item: Id | null
  assoc: number
}

/** Where the person is in the doc. The room already says who they are. */
export interface Cursor {
  field: string
  anchor: Point
  head: Point
  color?: string
}

const COLOR = /^#[0-9a-f]{6}$/i

type Loose<T> = { [K in keyof T]?: unknown }

const looseOf = <T>(v: unknown): Loose<T> =>
  typeof v === "object" && v !== null ? v : {}

const isCount = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0

function idOf(v: unknown): Id | null {
  const { client, clock } = looseOf<Id>(v)
  return isCount(client) && isCount(clock) ? { client, clock } : null
}

function pointOf(v: unknown, field: string): Point | null {
  const { type, tname, item, assoc } = looseOf<Point>(v)
  const point = {
    type: idOf(type),
    // Another name would create, in the reader's document, a root that does not exist.
    tname: tname === field ? field : null,
    item: idOf(item),
    assoc: Number.isSafeInteger(assoc) ? (assoc as number) : 0,
  }
  return point.type || point.tname || point.item ? point : null
}

/** Checks everything: the reader's editor breaks on a malformed position. */
export function cursorOf(state: unknown): Cursor | null {
  const { field, anchor, head, color } = looseOf<Cursor>(state)
  if (!isName(field)) return null
  const from = pointOf(anchor, field)
  const to = pointOf(head, field)
  if (!from || !to) return null
  const isColor = typeof color === "string" && COLOR.test(color)
  return { field, anchor: from, head: to, ...(isColor ? { color } : {}) }
}

/** The parts of the document a cursor points to. */
export const idsOf = ({ anchor, head }: Cursor): Id[] =>
  [anchor.type, anchor.item, head.type, head.item].filter((id) => id !== null)
