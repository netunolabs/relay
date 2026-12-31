import { monitorEventLoopDelay } from "node:perf_hooks"
import { type Block, DOC, type LogEntry } from "@netunolabs/relay-server"
import {
  type Histogram,
  histogram,
  record,
  type Spread,
  spreadOf,
  sumOf,
  tenth,
} from "./histogram.ts"
import type { Route } from "./routes.ts"

const BUCKET_MS = 10_000
const KEPT_BUCKETS = 2_160
const LOOP_EVERY_MS = 10

export interface Meter {
  /** `status` 0: the connection dropped before the answer. `ms` of a turn ends at the headers. */
  answered(route: Route, status: number, ms: number): void
  /** These entries were just saved, after the commit. */
  stored(block: Block, entries: LogEntry[]): void
  /** What was measured between two times (epoch ms). It keeps measuring. */
  read(from: number, to: number): Reading
}

/** How many answers per class: `2xx`, `4xx`, `5xx`, and `0` for a dropped connection. */
export type Statuses = Record<string, number>

export interface Reading {
  /** The whole 10 s buckets the reading took: its ends go to their start and end. */
  from: number
  to: number
  /** How much of this span it measured, in ms. An API that started midway measured less. */
  spanMs: number
  routes: Partial<Record<Route, { status: Statuses; ms: Spread }>>
  /** All routes together. */
  all: Spread
  /** From an entry written in the room to its commit here, for the writes in this span. */
  lagMs: { doc: Spread; conversations: Spread }
  rows: number
  batches: number
  /** The content of the entries, without the base64. */
  bytes: number
  /** In fractions of a core. */
  cpu: number
  /** The worst p99 of the buckets. */
  loopP99Ms: number
  pool: { size: number; waiting: number }
}

interface Lags {
  doc: Histogram
  conversations: Histogram
}

/** What an API measured in 10 s. */
export interface Bucket {
  at: number
  routes: Partial<Record<Route, { status: Statuses; ms: Histogram }>>
  /** By the bucket the entry was written in: a late one belongs to its own span, not to this one. */
  lags: Record<number, Lags>
  rows: number
  batches: number
  bytes: number
  spanMs: number
  cpuMs: number
  loopMs: number
  pool: { size: number; waiting: number }
}

interface MeterOptions {
  /** The `pg.Pool`, if there is one. */
  pool?: { totalCount: number; waitingCount: number }
  /** Gets each bucket when it closes. */
  onClose?: (bucket: Bucket) => void
}

const bytesOf = (base64: string): number => Math.floor((base64.length * 3) / 4)

function cpuMs(): number {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1_000
}

const startOf = (ms: number) => Math.floor(ms / BUCKET_MS) * BUCKET_MS

function tally(into: Record<string, number>, kind: string, n = 1) {
  into[kind] = (into[kind] ?? 0) + n
}

const blank = (at: number): Bucket => ({
  at,
  routes: {},
  lags: {},
  rows: 0,
  batches: 0,
  bytes: 0,
  spanMs: 0,
  cpuMs: 0,
  loopMs: 0,
  pool: { size: 0, waiting: 0 },
})

/**
 * What these buckets measured in a span. Give it the later ones too: they hold the entries that
 * arrived late.
 */
export function readingOf(known: Bucket[], from: number, to: number): Reading {
  const isInside = (at: number) => at + BUCKET_MS > from && at < to
  const buckets = known.filter(({ at }) => isInside(at))
  const lags = known.flatMap((b) =>
    Object.entries(b.lags).flatMap(([at, lag]) =>
      isInside(Number(at)) ? lag : [],
    ),
  )
  const sum = (of: (b: Bucket) => number) =>
    buckets.reduce((all, b) => all + of(b), 0)
  const most = (of: (b: Bucket) => number) => Math.max(0, ...buckets.map(of))
  const names = new Set(
    buckets.flatMap((b) => Object.keys(b.routes) as Route[]),
  )
  const routes: Reading["routes"] = {}
  for (const name of names) {
    const all = buckets.flatMap((b) => b.routes[name] ?? [])
    const status: Statuses = {}
    for (const [kind, n] of all.flatMap((r) => Object.entries(r.status)))
      tally(status, kind, n)
    routes[name] = { status, ms: spreadOf(sumOf(all.map((r) => r.ms))) }
  }
  const everyMs = buckets.flatMap((b) =>
    Object.values(b.routes).map(({ ms }) => ms),
  )
  const starts = buckets.map((b) => b.at)
  const spanMs = sum((b) => b.spanMs)
  const cpu = sum((b) => b.cpuMs) / (spanMs || 1)
  return {
    from: starts.length ? Math.min(...starts) : 0,
    to: starts.length ? Math.max(...starts) + BUCKET_MS : 0,
    spanMs,
    routes,
    all: spreadOf(sumOf(everyMs)),
    lagMs: {
      doc: spreadOf(sumOf(lags.map(({ doc }) => doc))),
      conversations: spreadOf(
        sumOf(lags.map(({ conversations }) => conversations)),
      ),
    },
    rows: sum((b) => b.rows),
    batches: sum((b) => b.batches),
    bytes: sum((b) => b.bytes),
    cpu: Math.round(cpu * 1_000) / 1_000,
    loopP99Ms: most((b) => b.loopMs),
    pool: {
      size: most((b) => b.pool.size),
      waiting: most((b) => b.pool.waiting),
    },
  }
}

/** Measures in buckets of 10 s, and keeps the last 6 hours. */
export class BucketMeter implements Meter {
  private readonly options: MeterOptions
  private readonly buckets: Bucket[] = []
  private readonly loop = monitorEventLoopDelay({ resolution: LOOP_EVERY_MS })
  private cpuMs = cpuMs()
  private since = performance.now()

  constructor(options: MeterOptions = {}) {
    this.options = options
    this.loop.enable()
    // An idle API also closes its buckets and counts who waits for a connection.
    setInterval(() => this.watch(), 1_000).unref()
  }

  answered(route: Route, status: number, ms: number) {
    const { routes } = this.watch()
    routes[route] ??= { status: {}, ms: histogram() }
    const kind = status ? `${Math.floor(status / 100)}xx` : "0"
    tally(routes[route].status, kind)
    record(routes[route].ms, ms)
  }

  stored(block: Block, entries: LogEntry[]) {
    const bucket = this.open()
    const kind = block === DOC ? "doc" : "conversations"
    const now = Date.now()
    for (const { at, data } of entries) {
      const written = startOf(at)
      bucket.lags[written] ??= { doc: histogram(), conversations: histogram() }
      record(bucket.lags[written][kind], Math.max(0, now - at))
      bucket.bytes += bytesOf(data)
    }
    bucket.rows += entries.length
    bucket.batches++
  }

  read(from: number, to: number): Reading {
    this.sample(this.open())
    return readingOf(this.buckets, from, to)
  }

  private watch(): Bucket {
    const bucket = this.open()
    const { totalCount = 0, waitingCount = 0 } = this.options.pool ?? {}
    const { size, waiting } = bucket.pool
    bucket.pool.size = Math.max(size, totalCount)
    bucket.pool.waiting = Math.max(waiting, waitingCount)
    return bucket
  }

  /** The current bucket. The previous one closes when this one opens. */
  private open(): Bucket {
    const at = startOf(Date.now())
    const last = this.buckets.at(-1)
    if (last?.at === at) return last
    if (last) {
      this.sample(last)
      this.loop.reset()
      this.options.onClose?.(last)
    }
    const bucket = blank(at)
    this.buckets.push(bucket)
    if (this.buckets.length > KEPT_BUCKETS) this.buckets.shift()
    return bucket
  }

  private sample(bucket: Bucket) {
    const [cpu, now] = [cpuMs(), performance.now()]
    bucket.cpuMs = tenth(bucket.cpuMs + cpu - this.cpuMs)
    bucket.spanMs = tenth(bucket.spanMs + now - this.since)
    this.cpuMs = cpu
    this.since = now
    // Node also counts the pause between two samples.
    const late = this.loop.percentile(99) / 1e6 - LOOP_EVERY_MS
    bucket.loopMs = tenth(Math.max(0, late))
  }
}
