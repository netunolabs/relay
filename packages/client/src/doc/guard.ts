import type { Blocked } from "@netunolabs/relay-contract"

/** An open doc, for whoever decides what the editor may do. */
export interface Writer {
  canWrite(): boolean
  /** Only what makes the doc smaller gets in. */
  readonly blocked: Blocked | null
}

/** What is used from a ProseMirror transaction. */
export interface EditorTransaction {
  docChanged: boolean
  steps: readonly unknown[]
  getMeta(key: never): unknown
}

interface ReplaceStep {
  from: number
  to: number
  /** The inner part the step moves without deleting. */
  gapFrom?: number
  gapTo?: number
  slice?: {
    size: number
    content: { descendants(visit: (node: { isLeaf: boolean }) => void): void }
  }
}

// A mark or an attribute also makes the doc bigger, and has no `slice`.
function insertsNothing(step: unknown): boolean {
  const { from, to, gapFrom = 0, gapTo = 0, slice } = step as ReplaceStep
  if (!slice?.size) return slice !== undefined
  // Deleting everything leaves an empty block in its place: the editor's schema asks for one.
  if (slice.size >= to - from - (gapTo - gapFrom)) return false
  let isEmpty = true
  slice.content.descendants(({ isLeaf }) => {
    if (isLeaf) isEmpty = false
  })
  return isEmpty
}

/**
 * The ProseMirror plugin every editor of a field needs: an editor also changes the doc by itself.
 * `syncKey` is the key of what brings the room.
 */
export function writeGuard(writer: Writer, syncKey: unknown) {
  return {
    filterTransaction(tr: EditorTransaction): boolean {
      if (!tr.docChanged || tr.getMeta(syncKey as never)) return true
      if (!writer.canWrite()) return false
      return writer.blocked === null || tr.steps.every(insertsNothing)
    },
  }
}
