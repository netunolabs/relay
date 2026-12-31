import { isObject, isRoom } from "@netunolabs/relay-contract"
import type {
  ApiRoute,
  CallRow,
  LogRow,
  MetricRow,
  RoomRow,
  Rows,
} from "../protocol.ts"
import type { Row } from "./cloudflare.ts"

/**
 * How many numbers fit in a millisecond before they run into the next one. With 1,000, `n` would
 * go over the 15 digits that the route accepts in `before`.
 */
const PER_MS = 100
/** The room says how many people are in it every minute, and the metric takes time to arrive. */
const FRESH_MS = 180_000
/** How much is read of an instant that does not fit in a page. */
const MOST_AT_ONCE = 10_000

/** The time, in ms, before which every row has a number lower than this one. */
export const timeBefore = (n: number): number => Math.ceil(n / PER_MS)

const byTime = <T extends { at: number }>(a: T, b: T): number =>
  a.at - b.at || (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)

function withoutOldest<T extends { at: number }>(found: T[]): T[] {
  const oldest = Math.min(...found.map(({ at }) => at))
  return found.filter(({ at }) => at !== oldest)
}

/**
 * Numbers by time: a row has the same number in every read. If the query was cut, the oldest
 * instant may come in half, and is left for the next one.
 */
export async function numbered<T extends { at: number }>(
  read: (limit: number) => Promise<T[]>,
  { before = Infinity, max }: { before?: number | undefined; max: number },
): Promise<Rows<T & { n: number }>> {
  let limit = max
  let found = await read(limit)
  let whole = withoutOldest(found)
  // One instant filled the page: unless it comes whole, its numbers would change in every read.
  if (found.length >= limit && !whole.length) {
    limit = MOST_AT_ONCE
    found = await read(limit)
    whole = withoutOldest(found)
  }
  const isCut = found.length >= limit
  const sorted = [...(isCut && whole.length ? whole : found)].sort(byTime)
  let last = 0
  const rows = sorted
    .map((row) => {
      last = Math.max(row.at * PER_MS, last + 1)
      return { ...row, n: last }
    })
    .filter(({ n }) => n < before)
  return { rows: rows.slice(-max), hasMore: isCut || rows.length > max }
}

/** A 64-bit integer arrives as text. */
const numberOf = (v: unknown): number => Number(v) || 0
const textOf = (v: unknown): string => (typeof v === "string" ? v : "")
const msOf = (seconds: unknown): number => numberOf(seconds) * 1_000
const roomIn = (v: unknown): string | null => (isRoom(v) ? v : null)

/** What the metric tells about a room. It does not bring the id, the disk or the blocks. */
export function roomRows(rows: Row[], now = Date.now()): RoomRow[] {
  return rows.flatMap((row) => {
    if (!isRoom(row.room)) return []
    const at = msOf(row.at)
    // A room with people measures every minute: silence means that everyone has left.
    const isFresh = now - at < FRESH_MS
    return {
      ...{ room: row.room, heat: isFresh ? "hot" : "asleep" },
      connections: isFresh ? numberOf(row.connections) : 0,
      ...{ blocks: [], bytes: 0, archiveBytes: null, at },
    } satisfies RoomRow
  })
}

export function metricRows(rows: Row[]): MetricRow[] {
  const sums = new Map<string, MetricRow & { total: number }>()
  for (const row of rows) {
    const of = textOf(row.ev)
    const sum = sums.get(of) ?? {
      ...{ of, times: 0, count: 0, ms: { mean: 0, most: 0 }, age: 0 },
      ...{ outcomes: {}, at: 0, total: 0 },
    }
    const [times, outcome] = [numberOf(row.times), textOf(row.outcome)]
    sum.times += times
    sum.count += numberOf(row.count)
    sum.total += numberOf(row.total_ms)
    sum.ms.most = Math.max(sum.ms.most, numberOf(row.most_ms))
    sum.age = Math.max(sum.age, numberOf(row.age))
    sum.at = Math.max(sum.at, msOf(row.at))
    if (outcome) sum.outcomes[outcome] = times
    sums.set(of, sum)
  }
  return [...sums.values()]
    .map(({ total, ...sum }) => ({
      ...sum,
      ms: { ...sum.ms, mean: sum.times ? total / sum.times : 0 },
    }))
    .sort((a, b) => (a.of < b.of ? -1 : 1))
}

type Route = Exclude<ApiRoute, "*">

/** The measure that each call leaves. */
export const EV_OF: Record<Route, string> = {
  state: "load",
  sync: "sync",
  snapshot: "snapshot",
  turn: "turn",
}
const ROUTE_OF = new Map(
  Object.entries(EV_OF).map(([route, ev]) => [ev, route as Route]),
)
const FINE = new Set(["", "stored", "done", "silent"])

/** The status, if there was an answer, and why the call was no use, if it was no use. */
function endOf(route: Route, outcome: string) {
  if (/^\d+$/.test(outcome)) {
    const status = Number(outcome)
    // The Worker only measures the number of an answer that it could not use.
    return { status, failure: status < 400 ? "the answer was not valid" : null }
  }
  if (FINE.has(outcome)) return { status: 200, failure: null }
  if (outcome === "stopped")
    return { status: 200, failure: null, provoked: "the answer was stopped" }
  // A `gap` or a `gone` is an answer. For an agent, we only know that it did not end well.
  const isAnswer = route !== "turn" && outcome !== "unreachable"
  return { status: isAnswer ? 200 : null, failure: outcome }
}

/** Where the calls of this relay go. */
export interface End {
  leg: CallRow["leg"]
  to: URL | null
}

/** A call, from what the room measured of it. The bodies and the bytes are not measured. */
export function callOf(row: Row, { leg, to }: End): Omit<CallRow, "n"> {
  const route = ROUTE_OF.get(textOf(row.ev)) ?? "sync"
  const room = roomIn(row.room)
  const path = route === "state" ? `rooms/${room}/state` : route
  const ms = numberOf(row.ms)
  return {
    ...{ at: msOf(row.at), leg, route },
    address: to ? `${to.host}${to.pathname.replace(/\/$/, "")}/${path}` : "",
    ...{ room, method: route === "state" ? "GET" : "POST" },
    ...{ ms, totalMs: ms, sentBytes: 0, receivedBytes: 0, provoked: null },
    ...endOf(route, textOf(row.outcome)),
  }
}

/** The ones that Cloudflare itself adds to each line start with `$`. */
function attributesOf(v: unknown): Row {
  let all: unknown = v
  try {
    if (typeof v === "string") all = JSON.parse(v)
  } catch {}
  return isObject(all) ? all : {}
}

const HAS_ZONE = /(?:Z|[+-]\d\d:?\d\d)$/

/** The API answers the time in UTC, whether it says so or not. */
function timeOf(v: unknown): number {
  const text = `${v}`.replace(" ", "T")
  return Date.parse(HAS_ZONE.test(text) ? text : `${text}Z`) || 0
}

export function logOf(row: Row): Omit<LogRow, "n"> {
  const all = Object.entries(attributesOf(row.attributes))
  const own = Object.fromEntries(all.filter(([name]) => !name.startsWith("$")))
  const { ev, room, version: _, ...fields } = own
  const isEvent = typeof ev === "string"
  const said = textOf(row.error) || textOf(own.message) || JSON.stringify(own)
  return {
    ...{ at: timeOf(row.timestamp), level: textOf(row.level) || "log" },
    ...{ ev: isEvent ? ev : null, room: roomIn(room) },
    message: isEvent ? JSON.stringify(own) : said,
    fields: isEvent ? fields : null,
  }
}
