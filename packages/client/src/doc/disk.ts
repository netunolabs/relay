import type { Level } from "@netunolabs/relay-contract"
import * as idb from "lib0/indexeddb"
import * as Y from "yjs"
import { advance, type Ledger } from "./clocks.ts"
import { committed } from "./db.ts"
import type { UnmergedText } from "./unmerged.ts"

/** In `facts`, the key of an unmerged text its own database has not accepted yet. */
export const UNMERGED = "unmerged:"
const pieces = () => IDBKeyRange.bound(UNMERGED, `${UNMERGED}\uffff`)
/** And that of a tab that changed something the room did not confirm. */
const tabs = () => IDBKeyRange.upperBound(Infinity)

export const STORES: [string, IDBObjectStoreParameters?][] = [
  ["rows", { autoIncrement: true }],
  ["facts"],
]

/** What the copy knows about the document, besides its content. */
export interface Facts {
  level: Level
  /** The highest editor version that wrote to it. */
  editor: number
}

export interface SavedFacts extends Facts {
  confirmed: Uint8Array
  mine: number[]
}

/** The tabs that changed something the room did not confirm. The number changes on every edit. */
export type Marks = Map<number, number>

/** The doc on disk now. */
export interface Saved {
  rows: Uint8Array[]
  /** The key of the last row. */
  last: number
  unmerged: readonly UnmergedText[]
  unsent: Marks
}

/** A read of the whole disk. */
export interface Disk extends Saved {
  gen: number | undefined
  /** Each time the copy starts over, it is another one. */
  life: string | undefined
  known: SavedFacts | undefined
  /** A row does not open, and was left out. */
  isDamaged: boolean
}

export const NOTHING_SAVED: Saved = {
  ...{ rows: [], last: 0, unmerged: [], unsent: new Map() },
}

export function storesOf(
  db: IDBDatabase,
  mode: IDBTransactionMode = "readwrite",
) {
  const transaction = db.transaction(["rows", "facts"], mode)
  return {
    rows: transaction.objectStore("rows"),
    facts: transaction.objectStore("facts"),
  }
}

export type Stores = ReturnType<typeof storesOf>

async function lastOf({ rows }: Stores): Promise<number> {
  const keys: number[] = await idb.rtop(rows.getAllKeys())
  return keys.at(-1) ?? 0
}

/**
 * The rows that open. A damaged one may decode and only throw on entering the document, and then
 * Yjs leaves it half applied.
 */
function openable(rows: readonly Uint8Array[]): Uint8Array[] {
  const whole: Uint8Array[] = []
  let doc = new Y.Doc()
  for (const row of rows)
    try {
      Y.applyUpdate(doc, row)
      whole.push(row)
    } catch {
      doc = new Y.Doc()
      for (const good of whole) Y.applyUpdate(doc, good)
    }
  return whole
}

export async function scan(db: IDBDatabase): Promise<Disk> {
  const stores = storesOf(db, "readonly")
  const { facts, rows } = stores
  const [gen, life, known, keys, marks, waiting, all, last] = await Promise.all(
    [
      idb.rtop(facts.get("gen")) as Promise<number | undefined>,
      idb.rtop(facts.get("life")) as Promise<string | undefined>,
      idb.rtop(facts.get("known")) as Promise<SavedFacts | undefined>,
      idb.rtop(facts.getAllKeys(tabs())) as Promise<number[]>,
      idb.rtop(facts.getAll(tabs())) as Promise<number[]>,
      idb.rtop(facts.getAll(pieces())) as Promise<UnmergedText[]>,
      idb.rtop(rows.getAll()) as Promise<Uint8Array[]>,
      lastOf(stores),
    ],
  )
  const whole = openable(all)
  return {
    gen,
    life,
    known,
    unsent: new Map(keys.map((tab, i) => [tab, marks[i] ?? 0])),
    rows: whole,
    last,
    unmerged: waiting,
    isDamaged: whole.length < all.length,
  }
}

/** Empties the copy, if nothing got in after this read. */
export async function empty(stores: Stores, saved: Saved): Promise<boolean> {
  if ((await lastOf(stores)) !== saved.last) return false
  const keys: string[] = await idb.rtop(stores.facts.getAllKeys(pieces()))
  const known = new Set(saved.unmerged.map(({ id }) => UNMERGED + id))
  if (keys.some((key) => !known.has(key))) return false
  stores.rows.clear()
  stores.facts.clear()
  return committed(stores.rows)
}

/** Adds what another tab already knew. */
export function absorb(ledger: Ledger, { confirmed, mine }: SavedFacts) {
  advance(ledger.confirmed, Y.decodeStateVector(confirmed))
  for (const client of mine) ledger.mine.add(client)
}
