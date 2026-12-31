import { type EditCall, fromBase64, toBase64 } from "@netunolabs/relay-contract"
import * as Y from "yjs"
import { RelayError } from "./error.ts"
import type { ServerRoom } from "./room.ts"
import type { Permit, Written } from "./writes.ts"

const TRIES = 3

export type DocEdit = Permit & {
  /** The name that presence shows while it writes. */
  name: string
  /** The version of the editor whose blocks this code knows. */
  editorVersion: number
  /** Repeated, it is the same edit, and it goes in only once. */
  op?: string
  /** What an agent shows while it writes. To appear without editing, use `showAgent`. */
  presence?: Record<string, unknown>
}

/** Each field is a root: `doc.getXmlFragment(field)`. */
export type DocChange = (doc: Y.Doc) => void | Promise<void>

// Only what changed: the whole state would bring back everything that was deleted from the doc.
async function updateOf(state: string, change: DocChange) {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, fromBase64(state))
    const updates: Uint8Array[] = []
    doc.on("update", (update: Uint8Array) => updates.push(update))
    await change(doc)
    return updates.length ? toBase64(Y.mergeUpdates(updates)) : null
  } finally {
    doc.destroy()
  }
}

// A random clientID that already belonged to someone, or a doc that went back in time: reading again
// fixes both.
const isStale = (e: unknown) =>
  e instanceof RelayError && (e.code === "conflict" || e.code === "gap")

/**
 * Changes the doc as it is now. `change` can run again: touch only the document. Group the changes:
 * each call spends one of the person's thousand clientIDs a day.
 */
export async function editDoc(
  room: ServerRoom,
  edit: DocEdit,
  change: DocChange,
): Promise<Written> {
  const { op = crypto.randomUUID(), editorVersion: editor, ...rest } = edit
  for (let tries = 1; ; tries++) {
    const { seq, data } = await room.getDoc()
    const update = await updateOf(data, change)
    if (!update) return { seq }
    const call: EditCall = { ...rest, editor, op, update }
    try {
      return await room.ask<Written>("edit", call)
    } catch (e) {
      if (!isStale(e) || tries === TRIES) throw e
    }
  }
}
