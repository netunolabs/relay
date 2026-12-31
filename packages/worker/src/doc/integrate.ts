import * as Y from "yjs"

type Watch = (item: Y.Item, store: Y.Doc["store"]) => void

const { integrate } = Y.Item.prototype
let watch: Watch | null = null

// Yjs gives no warning before, and after it the time has already passed. Outside `watching`,
// nothing changes for other documents.
Y.Item.prototype.integrate = function (this: Y.Item, transaction, offset) {
  watch?.(this, transaction.doc.store)
  integrate.call(this, transaction, offset)
}

/** Sees each item right before Yjs puts it on the page. To throw is to keep the item out. */
export function watching(each: Watch, work: () => void) {
  watch = each
  try {
    work()
  } finally {
    watch = null
  }
}
