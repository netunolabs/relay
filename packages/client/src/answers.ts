import {
  applyLine,
  type Turn,
  type TurnFrame,
} from "@netunolabs/relay-contract"

/**
 * The answers with the new pieces. `null` means one is missing: the text would have a gap, and only
 * opening it again brings it whole.
 */
export function extended(
  answers: readonly Turn[],
  { set }: TurnFrame,
): readonly Turn[] | null {
  let next = answers
  for (const { id, v, lines } of set) {
    const turn = next.find((l) => l.id === id)
    if (!turn || v <= turn.v) continue
    if (v > turn.v + 1) return null
    const parts = lines.reduce(applyLine, turn.parts)
    next = next.map((l) => (l === turn ? { ...turn, v, parts } : l))
  }
  return next
}
