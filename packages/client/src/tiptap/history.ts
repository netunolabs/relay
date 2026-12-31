import * as Y from "yjs"

/**
 * Whether undo may delete this. What is left in a block this person created belongs to others, and
 * stays. If the block is broken, `heal` completes it.
 */
function isSpent({ content }: Y.Item): boolean {
  const type = content instanceof Y.ContentType ? content.type : null
  const holds = type instanceof Y.XmlText || type instanceof Y.XmlElement
  return !holds || type.length === 0
}

/**
 * Yjs merges into one item the neighbors an undo brought back, and the next undo would delete too
 * much. Here each earlier piece gets a pair of its size.
 */
function align(
  tr: Y.Transaction,
  { insertions }: Y.UndoManager["undoStack"][number],
) {
  Y.iterateDeletedStructs(tr, insertions, (struct) => {
    const chain: Y.Item[] = []
    for (let one = struct; one instanceof Y.Item; ) {
      chain.push(one)
      if (!one.redone) break
      one = Y.getItemCleanStart(tr, one.redone)
    }
    const length = Math.min(...chain.map((one) => one.length))
    for (const { id, length: whole } of chain)
      if (whole > length)
        Y.getItemCleanStart(tr, Y.createID(id.client, id.clock + length))
  })
}

/** Prepares y-tiptap's history for a doc with many people. Returns how to release it. */
export function tend(history: Y.UndoManager): () => void {
  const { doc, destroy } = history
  const cut = (tr: Y.Transaction) => {
    if (tr.origin !== history) return
    const { undoing, undoStack, redoStack } = history
    for (const step of undoing ? undoStack : redoStack) align(tr, step)
  }
  doc.on("beforeTransaction", cut)
  history.deleteFilter = isSpent
  // A plugin that comes later, like a menu's, recreates every view, and y-tiptap's would end the
  // history. Only listeners leave: the next view adds them.
  history.destroy = () => history._observers.clear()
  return () => {
    doc.off("beforeTransaction", cut)
    history.destroy = destroy
    history.destroy()
  }
}
