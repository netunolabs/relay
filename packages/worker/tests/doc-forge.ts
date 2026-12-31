import { blockOf, FIELD, varints, type Y } from "./doc-peer.ts"

/** Edits built byte by byte: what Yjs reads, and no editor would write. */

export type Id = readonly [client: number, clock: number]
export type Erased = [client: number, ranges: [clock: number, len: number][]]

interface Content {
  ref: number
  body: ArrayLike<number>
  /** How many positions it takes. */
  length: number
}

/** Without neighbors, a piece says which block it is in; without a block, which field. */
export interface Piece extends Content {
  after?: Id | null
  before?: Id | null
  within?: Id | null
  field?: string
  key?: string
}

const encoder = new TextEncoder()

function word(text: string): number[] {
  const bytes = encoder.encode(text)
  return [...varints([bytes.length]), ...bytes]
}

/** Only the size of what a deleted block had inside. */
export const collected = (length: number): Content => ({
  ref: 0,
  body: varints([length]),
  length,
})
export const gone = (length: number): Content => ({
  ref: 1,
  body: varints([length]),
  length,
})
export const text = (letters: string): Content => ({
  ref: 4,
  body: word(letters),
  length: letters.length,
})
export const mark = (key: string, json: string): Content => ({
  ref: 6,
  body: [...word(key), ...word(json)],
  length: 1,
})
export const block = (name: string): Content => ({
  ref: 7,
  body: [3, ...word(name)],
  length: 1,
})
export const lines: Content = { ref: 7, body: [6], length: 1 }
export const values = (...all: string[]): Content => ({
  ref: 8,
  body: [all.length, ...all.flatMap((v) => [119, ...word(v)])],
  length: all.length,
})
/** A gap: says that something is missing before the next piece. */
export const missing = (length: number): Content => ({
  ref: 10,
  body: varints([length]),
  length,
})

function home({ within, field = FIELD, key }: Piece): number[] {
  const parent = within ? [0, ...varints([...within])] : [1, ...word(field)]
  return key === undefined ? parent : [...parent, ...word(key)]
}

function bytesOf(piece: Piece): number[] {
  const { ref, body, after, before, key } = piece
  if (ref === 0 || ref === 10) return [ref, ...Array.from(body)]
  const sides = (after ? 0x80 : 0) | (before ? 0x40 : 0)
  return [
    ref | sides | (key === undefined ? 0 : 0x20),
    ...(after ? varints([...after]) : []),
    ...(before ? varints([...before]) : []),
    ...(after || before ? [] : home(piece)),
    ...Array.from(body),
  ]
}

const erasures = (erased: Erased[]) => [
  ...varints([erased.length]),
  ...erased.flatMap(([client, ranges]) =>
    Array.from(varints([client, ranges.length, ...ranges.flat()])),
  ),
]

/** These pieces, one after another, in the count of one clientID. */
export function forged(
  client: number,
  clock: number,
  pieces: Piece[],
  erased: Erased[] = [],
): Uint8Array {
  const head = pieces.length ? [1, pieces.length, client, clock] : [0]
  return Uint8Array.from([
    ...varints(head),
    ...pieces.flatMap(bytesOf),
    ...erasures(erased),
  ])
}

/** Like someone who types backwards: each character before the last one, and none of them join. */
export function backwards(
  client: number,
  count: number,
  first: Omit<Piece, keyof Content>,
  letter = "x",
): Uint8Array {
  const { after } = first
  const pieces = Array.from({ length: count }, (_, i): Piece => {
    if (i === 0) return { ...text(letter), ...first }
    return { ...text(letter), after: after ?? null, before: [client, i - 1] }
  })
  return forged(client, 0, pieces)
}

const idOf = (item: Y.Item | null): Id => {
  if (!item) throw new Error("nothing there")
  return [item.id.client, item.id.clock]
}

export const blockId = (doc: Y.Doc, i = 0, field = FIELD): Id =>
  idOf(blockOf(doc, i, field)._item)

/** The id of the text of a block. */
export const linesId = (doc: Y.Doc, i = 0, field = FIELD): Id =>
  idOf(linesOf(doc, i, field)._item)

/** The id of a character of that text. */
export function letterId(doc: Y.Doc, letter: number, i = 0, field = FIELD): Id {
  let left = letter
  for (let o = linesOf(doc, i, field)._start; o; o = o.right) {
    if (o.deleted || !o.countable) continue
    if (left < o.length) return [o.id.client, o.id.clock + left]
    left -= o.length
  }
  throw new Error(`no letter ${letter}`)
}

const linesOf = (doc: Y.Doc, i: number, field: string) =>
  blockOf(doc, i, field).get(0) as Y.XmlText
