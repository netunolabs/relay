const LEAST_MS = 0.1
const GROWTH = 1.05
const LAST_BIN = 424

/** How many values fell in each bin. It is JSON, and two add up: good for the log and in memory. */
export interface Histogram {
  bins: Record<number, number>
  max: number
}

/** In ms. A percentile is off by up to 2.5%, and the max is exact. */
export interface Spread {
  count: number
  p50: number
  p95: number
  p99: number
  max: number
}

export const histogram = (): Histogram => ({ bins: {}, max: 0 })

function binOf(ms: number): number {
  if (ms <= LEAST_MS) return 0
  const bin = Math.ceil(Math.log(ms / LEAST_MS) / Math.log(GROWTH))
  return Math.min(bin, LAST_BIN)
}

export const tenth = (n: number): number => Math.round(n * 10) / 10

export function record(into: Histogram, ms: number) {
  const bin = binOf(ms)
  into.bins[bin] = (into.bins[bin] ?? 0) + 1
  into.max = Math.max(into.max, tenth(ms))
}

export function sumOf(all: Histogram[]): Histogram {
  const sum = histogram()
  for (const { bins, max } of all) {
    for (const [bin, count] of Object.entries(bins))
      sum.bins[Number(bin)] = (sum.bins[Number(bin)] ?? 0) + count
    sum.max = Math.max(sum.max, max)
  }
  return sum
}

export function spreadOf({ bins, max }: Histogram): Spread {
  // The integer keys of an object always come in ascending order.
  const counts = Object.entries(bins).map(
    ([bin, n]) => [Number(bin), n] as const,
  )
  const count = counts.reduce((all, [, n]) => all + n, 0)
  const at = (share: number): number => {
    let left = share * count
    for (const [bin, n] of counts) {
      left -= n
      if (left <= 0)
        return tenth(Math.min(max, LEAST_MS * GROWTH ** (bin - 0.5)))
    }
    return 0
  }
  return { count, p50: at(0.5), p95: at(0.95), p99: at(0.99), max }
}
