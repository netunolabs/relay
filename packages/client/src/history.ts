import type { Message } from "@netunolabs/relay-contract"

type Messages = readonly Message[]

/** With one more, in `seq` order. One that is already there stays as it is. */
export function withMessage(known: Messages, message: Message): Messages {
  if (known.some((m) => m.id === message.id)) return known
  const at = known.findLastIndex((m) => m.seq < message.seq) + 1
  return known.toSpliced(at, 0, message)
}

/** The latest, as the room tells them, and what was known before them, if it reaches them. */
export const withLatest = (known: Messages, latest: Messages): Messages =>
  withOlder(latest, known) ?? latest

/** With an older page in front. `null` if it would leave a gap in the middle. */
export function withOlder(known: Messages, page: Messages): Messages | null {
  const first = known[0]?.seq ?? 0
  const before = page
    .filter((m) => m.seq < first)
    .toSorted((a, b) => a.seq - b.seq)
  if (before.at(-1)?.seq !== first - 1) return null
  const ids = new Set<string>()
  // A late repeat brings an id again, with another `seq`: the first one wins.
  return [...before, ...known].filter(({ id }) => ids.size < ids.add(id).size)
}
