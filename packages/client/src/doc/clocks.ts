import * as Y from "yjs"

/** The first clock of each clientID that is not here yet. */
export type Clocks = Map<number, number>

export const clockOf = (clocks: Clocks, client: number) =>
  clocks.get(client) ?? 0

export function advance(into: Clocks, from: Iterable<[number, number]>) {
  for (const [client, clock] of from)
    into.set(client, Math.max(clock, clockOf(into, client)))
}

export const clocksOf = (doc: Y.Doc): Clocks =>
  Y.decodeStateVector(Y.encodeStateVector(doc))

/** How far an update goes. */
export const reachOf = (update: Uint8Array): Clocks =>
  Y.parseUpdateMeta(update).to

export type Deletes = ReturnType<typeof Y.createDeleteSet>

/** Everything `part` deletes, `all` deletes too. */
export const covers = (all: Deletes, part: Deletes): boolean =>
  Y.equalDeleteSets(all, Y.mergeDeleteSets([all, part]))

/** The document already has everything in this update. */
export function holds(doc: Y.Doc, update: Uint8Array): boolean {
  const known = clocksOf(doc)
  for (const [client, clock] of reachOf(update))
    if (clock > clockOf(known, client)) return false
  const gone = Y.createDeleteSetFromStructStore(doc.store)
  return covers(gone, Y.decodeUpdate(update).ds)
}

/** What the editor changed while the person could not write. It does not leave this tab. */
export class Strays {
  readonly from: Clocks = new Map()
  deleted: Deletes = Y.createDeleteSet()

  get any(): boolean {
    return this.from.size > 0 || this.deleted.clients.size > 0
  }

  add(update: Uint8Array) {
    for (const [client, clock] of Y.parseUpdateMeta(update).from)
      if (!this.from.has(client)) this.from.set(client, clock)
    const { ds } = Y.decodeUpdate(update)
    this.deleted = Y.mergeDeleteSets([this.deleted, ds])
  }
}

/** What is known about a document. The copy and the connection share the same one. */
export interface Ledger {
  /** This person's clientIDs, from all their tabs in this browser. */
  readonly mine: Set<number>
  /** What the room already saved. It can be more than this document has. */
  readonly confirmed: Clocks
  readonly strays: Strays
}

export const newLedger = (): Ledger => ({
  mine: new Set(),
  confirmed: new Map(),
  strays: new Strays(),
})

/** The span of a clientID that the person wrote and the room does not have. */
export function unsentOf(
  { mine, confirmed, strays }: Ledger,
  client: number,
): readonly [from: number, to: number] {
  if (!mine.has(client)) return [0, 0]
  return [clockOf(confirmed, client), strays.from.get(client) ?? Infinity]
}

export function isUnsent(ledger: Ledger, { client, clock }: Y.ID): boolean {
  const [from, to] = unsentOf(ledger, client)
  return from <= clock && clock < to
}

export const hasUnsent = (doc: Y.Doc, ledger: Ledger): boolean =>
  [...ledger.mine].some((client) => {
    const [from, to] = unsentOf(ledger, client)
    return Math.min(Y.getState(doc.store, client), to) > from
  })
