export interface Numbered {
  n: number
}

/** Joins in the order of `n` and keeps the last `max`. A row that comes again with the same `n` replaces the old one. */
export function join<T extends Numbered>(
  rows: readonly T[],
  incoming: readonly T[],
  max: number,
): readonly T[] {
  if (!incoming.length) return rows
  let last = rows.at(-1)?.n ?? 0
  const isAhead = incoming.every(({ n }) => {
    const isNext = n > last
    last = n
    return isNext
  })
  if (isAhead) return [...rows, ...incoming].slice(-max)
  const byN = new Map([...rows, ...incoming].map((row) => [row.n, row]))
  return [...byN.values()].sort((a, b) => a.n - b.n).slice(-max)
}

/** Whether a row is missing between the last one here and the newest one that arrived. */
export function hasGap(last: number, incoming: readonly Numbered[]): boolean {
  const fresh = new Set(incoming.map(({ n }) => n).filter((n) => n > last))
  return Math.max(last, ...fresh) - last > fresh.size
}
