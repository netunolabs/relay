import * as Y from "yjs"
import type { Change } from "./change.ts"
import type { Steps } from "./steps.ts"

type Piece = Y.Item | Y.GC
type Read = Pick<Change, "structs" | "ds">
type Point = [client: number, clock: number, erases: boolean]

export interface Cut {
  item: Y.Item
  clock: number
}

// Making room in the middle of the list of pieces pushes the rest of it: a hundred in the same list
// are fine.
const FEW = 100
const MOVED_PER_STEP = 100

const mergeItems = Y.Item.prototype.mergeWith
const mergeGone = Y.GC.prototype.mergeWith
let paused = false

// Yjs joins the pieces one by one, and pushes the whole list each time.
Y.Item.prototype.mergeWith = function (this: Y.Item, right) {
  return !paused && mergeItems.call(this, right)
}
Y.GC.prototype.mergeWith = function (this: Y.GC, right) {
  return !paused && mergeGone.call(this, right)
}

function joins(left: Piece, right: Piece): boolean {
  if (left.deleted !== right.deleted) return false
  if (left instanceof Y.GC)
    return right instanceof Y.GC && mergeGone.call(left, right)
  if (right instanceof Y.GC || !mergeItems.call(left, right)) return false
  const { parent, parentSub } = right
  if (parentSub === null || !(parent instanceof Y.AbstractType)) return true
  if (parent._map.get(parentSub) === right) parent._map.set(parentSub, left)
  return true
}

/** From where to where a transaction made changes, in each clientID. */
function touchedIn(transaction: Y.Transaction) {
  const spans = new Map<number, [from: number, to: number]>()
  const touch = (client: number, from: number, to: number) => {
    const [first, last] = spans.get(client) ?? [from, to]
    spans.set(client, [Math.min(first, from), Math.max(last, to)])
  }
  const { beforeState, afterState, deleteSet, _mergeStructs } = transaction
  for (const [client, clock] of afterState) {
    const known = beforeState.get(client) ?? 0
    if (known < clock) touch(client, known, clock - 1)
  }
  for (const [client, ranges] of deleteSet.clients)
    for (const { clock, len } of ranges) touch(client, clock, clock + len - 1)
  for (const { id } of _mergeStructs) touch(id.client, id.clock, id.clock)
  return spans
}

/** Joins at once what a transaction left in pieces. Returns how many it went through. */
export function joinAll(transaction: Y.Transaction): number {
  const { clients } = transaction.doc.store
  let passed = 0
  for (const [client, [from, to]] of touchedIn(transaction)) {
    const all = clients.get(client) ?? []
    const end = Math.min(Y.findIndexSS(all, to) + 2, all.length)
    const start = Math.max(Y.findIndexSS(all, from), 1)
    let last = all[start - 1]
    let kept = start
    for (let i = start; i < end; i++) {
      const next = all[i]
      if (!last || !next || joins(last, next)) continue
      all[kept++] = next
      last = next
    }
    if (kept < end) all.splice(kept, end - kept)
    passed += end - start
  }
  return passed
}

/** Everything done in here is joined at the end, in a single transaction. */
export function inBulk(
  doc: Y.Doc,
  local: boolean,
  work: (transaction: Y.Transaction) => void,
) {
  paused = true
  try {
    Y.transact(doc, work, null, local)
  } finally {
    paused = false
  }
}

/** Where an edit can split a piece in two, without repeats. */
export function* pointsOf({ structs, ds }: Read): Generator<Point> {
  const seen = new Map<number, Set<number>>()
  const isNew = (client: number, clock: number) => {
    const known = seen.get(client) ?? new Set()
    seen.set(client, known)
    return !known.has(clock) && known.add(clock)
  }
  for (const s of structs) {
    if (!(s instanceof Y.Item)) continue
    const { origin, rightOrigin } = s
    if (origin && isNew(origin.client, origin.clock + 1))
      yield [origin.client, origin.clock + 1, false]
    if (rightOrigin && isNew(rightOrigin.client, rightOrigin.clock))
      yield [rightOrigin.client, rightOrigin.clock, false]
  }
  for (const [client, ranges] of ds.clients)
    for (const { clock, len } of ranges)
      for (const at of [clock, clock + len])
        if (isNew(client, at)) yield [client, at, true]
}

function pieceAt(pieces: Piece[], clock: number): Piece | null {
  const last = pieces.at(-1)
  if (!last || clock >= last.id.clock + last.length) return null
  return pieces[Y.findIndexSS(pieces, clock)] ?? null
}

export interface Cuts {
  /** In what is already on the page. */
  page: Cut[]
  /**
   * In what the edit itself brings: Yjs only makes these cuts as it places each piece, one by
   * one.
   */
  own: Y.Item[]
}

/** Everything an edit splits. */
export function cutsIn(doc: Y.Doc, change: Read, steps?: Steps): Cuts {
  const { store } = doc
  const cuts: Cuts = { page: [], own: [] }
  const own = Map.groupBy(steps ? change.structs : [], (s) => s.id.client)
  for (const [client, clock, erases] of pointsOf(change)) {
    const known = store.clients.get(client) ?? []
    const fresh = (own.get(client) ?? []) as Piece[]
    const isOwn = clock >= Y.getState(store, client)
    const item = pieceAt(isOwn ? fresh : known, clock)
    if (!(item instanceof Y.Item) || item.id.clock === clock) continue
    if (erases && item.deleted) continue
    if (isOwn) cuts.own.push(item)
    else cuts.page.push({ item, clock })
    const length = known.length + fresh.length + cuts.own.length
    if (isOwn) steps?.spend(length / MOVED_PER_STEP)
  }
  return cuts
}

/** Makes in a single pass the cuts that Yjs would make one by one. */
export function cutAll(transaction: Y.Transaction, cuts: Cut[]) {
  const { clients } = transaction.doc.store
  for (const [client, own] of Map.groupBy(cuts, (c) => c.item.id.client)) {
    if (own.length < FEW) continue
    const clocks = own.map((c) => c.clock).sort((a, b) => a - b)
    const cut: Piece[] = []
    let next = 0
    for (let s of clients.get(client) ?? []) {
      cut.push(s)
      const end = s.id.clock + s.length
      for (; (clocks[next] ?? end) < end; next++) {
        // This way, Yjs only makes room in a list of one piece.
        clients.set(client, [s])
        const id = Y.createID(client, clocks[next] ?? end)
        s = Y.getItemCleanStart(transaction, id)
        cut.push(s)
      }
    }
    clients.set(client, cut)
  }
}
