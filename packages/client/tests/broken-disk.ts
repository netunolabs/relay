import "fake-indexeddb/auto"
import { vi } from "vitest"
import { Vault } from "../src/vault.ts"
import type { FakeRoom } from "./doc-room.ts"

/** Refuses the transaction, never answers, or answers after a while. */
export type Fault = "abort" | "silent" | "late"

// What fake-indexeddb has inside. Held before it starts, a transaction blocks the ones after it, as
// on a real disk.
interface Transaction {
  readonly mode: IDBTransactionMode
  readonly db: IDBDatabase
  _started: boolean
  _start(): void
  _abort(error: string): void
}

const proto = IDBTransaction.prototype as unknown as Transaction

interface Options {
  /** Says whether this transaction fails. */
  strikes?: (mode: IDBTransactionMode) => boolean
  lateMs?: number
}

type Rule = (transaction: Transaction) => boolean

const realStart = proto._start
const rules = new Set<Rule>()

function follow(rule: Rule) {
  // A test that failed midway does not break the disk of the next one.
  if (!vi.isMockFunction(proto._start)) rules.clear()
  rules.add(rule)
  vi.spyOn(proto, "_start").mockImplementation(function (this: Transaction) {
    if (this._started || this.mode === "versionchange")
      return realStart.call(this)
    if (![...rules].some((strikes) => strikes(this))) realStart.call(this)
  })
}

function breakDisk(
  isBroken: (name: string) => boolean,
  fault: Fault,
  { strikes = () => true, lateMs = 4_000 }: Options,
) {
  const held: Transaction[] = []
  const rule: Rule = (transaction) => {
    if (!isBroken(transaction.db.name) || !strikes(transaction.mode))
      return false
    if (fault === "abort") transaction._abort("QuotaExceededError")
    else {
      transaction._started = true
      if (fault === "silent") held.push(transaction)
      else setTimeout(() => realStart.call(transaction), lateMs)
    }
    return true
  }
  follow(rule)
  /** The browser starts over: what was held never happened. */
  const restart = () => {
    for (const transaction of held.splice(0)) transaction._abort("AbortError")
  }
  const stop = () => {
    rules.delete(rule)
    restart()
  }
  return { restart, stop }
}

const isCopyOf = (room: FakeRoom, name: string) =>
  name.endsWith(`:${encodeURIComponent(room.name)}:doc`)

/** The names of someone's databases in this browser. */
export const copyName = (room: FakeRoom, person: string) =>
  new Vault(`user:${person}`).name(room.name, "doc")
export const unmergedName = (person: string) =>
  new Vault(`user:${person}`).name("unmerged")

/** Breaks the database of this room's copies. */
export const breakCopies = (
  room: FakeRoom,
  fault: Fault,
  options: Options = {},
) => breakDisk((name) => isCopyOf(room, name), fault, options)

/** Breaks everyone's database of unmerged texts. */
export const breakUnmerged = (fault: Fault, options: Options = {}) =>
  breakDisk((name) => name.endsWith(":unmerged"), fault, options)

export const breakBoth = (fault: Fault, options: Options = {}) =>
  breakDisk(() => true, fault, options)

/**
 * The tab died: what it did not finish writing never happened, and nothing else from it gets in.
 */
export function kill(db: IDBDatabase) {
  const { transactions } = (
    db as unknown as {
      _rawDatabase: { transactions: (Transaction & { _state: string })[] }
    }
  )._rawDatabase
  for (const transaction of transactions)
    if (transaction.db === db && transaction._state !== "finished")
      transaction._abort("AbortError")
  db.close()
}

/** Only the first transaction of this mode. */
export function onlyTheFirst(mode: IDBTransactionMode) {
  let struck = false
  return (now: IDBTransactionMode) => {
    if (struck || now !== mode) return false
    struck = true
    return true
  }
}

const answerOf = <T>(request: IDBRequest<T>) =>
  new Promise<T>((done, fail) => {
    request.onsuccess = () => done(request.result)
    request.onerror = () => fail(request.error)
  })

type Work<T> = (rows: IDBObjectStore, facts: IDBObjectStore) => IDBRequest<T>

async function inside<T>(name: string, work: Work<T>): Promise<T> {
  const db = await answerOf(indexedDB.open(name))
  const change = db.transaction(["rows", "facts"], "readwrite")
  const answer = await answerOf(
    work(change.objectStore("rows"), change.objectStore("facts")),
  )
  db.close()
  return answer
}

/** Changes someone's copy from outside the client. */
export const onDisk = <T>(room: FakeRoom, person: string, work: Work<T>) =>
  inside(copyName(room, person), work)

/** The databases of this browser with something from a copy of the doc. */
export async function copiesOf(room: FakeRoom): Promise<string[]> {
  const copies: string[] = []
  for (const { name = "" } of await indexedDB.databases()) {
    if (!isCopyOf(room, name)) continue
    const rows = await inside(name, (rows) => rows.count())
    const facts = await inside(name, (_, facts) => facts.count())
    if (rows + facts) copies.push(name)
  }
  return copies
}

/** The rows kept on disk. */
export const rowsOf = (room: FakeRoom, person: string): Promise<Uint8Array[]> =>
  onDisk(room, person, (rows) => rows.getAll())

export async function bytesOf(room: FakeRoom, person: string): Promise<number> {
  const rows = await rowsOf(room, person)
  return rows.reduce((sum, row) => sum + row.byteLength, 0)
}
