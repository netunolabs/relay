import * as idb from "lib0/indexeddb"

const LIMIT_MS = 3_000

/**
 * The browser database sometimes fails, and sometimes never answers. It is an extra, so it keeps
 * nobody out of the doc. `null` is either case.
 */
export function withinLimit<T>(work: () => Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), LIMIT_MS)
  })
  // Starts now: the caller relies on the order of the transactions.
  const safe = (async () => work())().catch(() => null)
  return Promise.race([safe, late]).finally(() => clearTimeout(timer))
}

export async function openDb(
  name: string,
  stores: [string, IDBObjectStoreParameters?][],
): Promise<IDBDatabase | null> {
  const opening = (async () =>
    idb.openDB(name, (db) => idb.createStores(db, stores)))()
  const db = await withinLimit(() => opening)
  if (!db)
    opening.then(
      (late) => late.close(),
      () => {},
    )
  return db
}

/** An accepted request is not on disk yet: only the end of the transaction says that. */
export const committed = ({ transaction }: IDBObjectStore): Promise<true> =>
  new Promise((done, fail) => {
    transaction.addEventListener("complete", () => done(true))
    transaction.addEventListener("abort", () => fail(transaction.error))
  })

/** Rolls back the whole transaction, if it has not ended yet. */
export function rollBack(transaction: IDBTransaction) {
  try {
    transaction.abort()
  } catch {}
}
