import * as Y from "yjs"
import type { Ledger } from "./clocks.ts"
import { Fields } from "./fields.ts"
import {
  type UnmergedReason,
  type UnmergedText,
  unmergedOf,
} from "./unmerged.ts"
import { type Reading, type Salvage, salvage, unsentIn } from "./unsent.ts"

const found = ({ spans }: UnmergedText) => spans.length > 0

export const leftoversOf = ({ overwritten, orphan }: Salvage): UnmergedText[] =>
  [
    unmergedOf(overwritten, "overwritten"),
    unmergedOf(orphan, "broken_copy"),
  ].filter(found)

/** What the room does not have from these changes. `rows` are the ones that came from disk. */
export function leftoversIn(
  updates: readonly Uint8Array[],
  rows: readonly Uint8Array[],
  ledger: Ledger,
  reading: Reading,
  why: UnmergedReason,
): UnmergedText[] {
  // In a separate document: the screen does not blink with the other tabs' content.
  const all = new Fields()
  all.transact(() => {
    for (const update of updates) Y.applyUpdate(all, update)
  })
  const unsent = unsentIn(all, ledger, reading).map((e) => unmergedOf(e, why))
  const lost = leftoversOf(salvage(all, rows, ledger))
  all.destroy()
  return [...unsent, ...lost]
}
