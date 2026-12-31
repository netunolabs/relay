import { Problem } from "../../problem.ts"

/**
 * A text inside a query. Analytics Engine takes no parameters, and does not document how to
 * escape a quote.
 */
function quoted(text: string): string {
  if (/^[\w.:@/+-]*$/.test(text)) return `'${text}'`
  throw new Problem(`"${text}" cannot go into a query`)
}

const all = (...conditions: (string | false | undefined)[]): string =>
  `WHERE ${conditions.filter(Boolean).join(" AND ")}`

const since = (minutes: number) =>
  `timestamp >= NOW() - INTERVAL '${minutes}' MINUTE`

/** The last minutes, or the span between two times (epoch ms). */
type Span = { minutes: number } | { from: number; to: number }

const within = (span: Span): string =>
  "minutes" in span
    ? since(span.minutes)
    : `timestamp >= toDateTime(${Math.floor(span.from / 1_000)}) AND timestamp <= toDateTime(${Math.ceil(span.to / 1_000)})`

/** With `version`, only what that version wrote. */
export type TotalsAsk = Span & { version?: string }

export interface LogSource {
  account: string
  /** The name of the Worker. */
  script: string
}

// The columns are the ones of `measure`, in worker/src/telemetry.ts.
/**
 * Each measure of the relay, added up by block and by how it ended. `variance` is the one of
 * `count`: in a burst, Cloudflare keeps a sample.
 */
export const totals = (dataset: string, { version, ...span }: TotalsAsk) =>
  `SELECT index1 AS ev, blob5 AS block, blob4 AS outcome,
    SUM(_sample_interval) AS total,
    SUM(_sample_interval * double1) AS count,
    SUM(_sample_interval * (_sample_interval - 1) * double1 * double1) AS variance,
    quantileExactWeighted(0.95)(double2, _sample_interval) AS p95_ms,
    MAX(double3) AS max_age_ms
  FROM ${dataset}
  ${all(within(span), version && `blob3 = ${quoted(version)}`)}
  GROUP BY ev, block, outcome ORDER BY ev, total DESC`

const logsFrom = ({ account, script }: LogSource) =>
  `accountTag = ${quoted(account)} AND scriptName = ${quoted(script)}`

/** How many log lines of each level and event. */
export const logTotals = (
  source: LogSource,
  { minutes, version }: { minutes: number; version?: string },
) =>
  `SELECT level, attributes['ev'] AS ev, COUNT(*) AS total
  FROM logs.workersLogs
  ${all(
    logsFrom(source),
    since(minutes),
    version && `attributes['version'] = ${quoted(version)}`,
  )}
  GROUP BY level, ev`

const inRoom = (room: string | undefined) => room && `blob1 = ${quoted(room)}`

/** The last time each room said how many people are in it. An empty one says nothing. */
export const rooms = (dataset: string, minutes: number, max: number) =>
  `SELECT blob1 AS room, argMax(double1, timestamp) AS connections,
    MAX(toUnixTimestamp(timestamp)) AS at
  FROM ${dataset}
  ${all(since(minutes), "index1 = 'gauge'")}
  GROUP BY room ORDER BY at DESC LIMIT ${max}`

/** Whether the room measured something in the three months that Cloudflare keeps. */
export const known = (dataset: string, room: string) =>
  `SELECT COUNT() AS total FROM ${dataset}
  ${all("timestamp >= NOW() - INTERVAL '90' DAY", inRoom(room))}`

export const metrics = (dataset: string, minutes: number) =>
  `SELECT index1 AS ev, blob4 AS outcome,
    SUM(_sample_interval) AS times,
    SUM(_sample_interval * double1) AS count,
    SUM(_sample_interval * double2) AS total_ms,
    MAX(double2) AS most_ms, MAX(double3) AS age,
    MAX(toUnixTimestamp(timestamp)) AS at
  FROM ${dataset}
  ${all(since(minutes))}
  GROUP BY ev, outcome`

export interface RowsIn {
  minutes: number
  room?: string
  /** Only before this time, in ms. */
  below?: number
  max: number
}

/** Each of these measures, one by one. Analytics Engine only sorts by a column that it returns. */
export const measured = (
  dataset: string,
  evs: string[],
  { minutes, room, below, max }: RowsIn,
) =>
  `SELECT index1 AS ev, blob1 AS room, blob4 AS outcome, double2 AS ms,
    toUnixTimestamp(timestamp) AS at
  FROM ${dataset}
  ${all(
    since(minutes),
    `index1 IN (${evs.map(quoted).join(", ")})`,
    inRoom(room),
    below !== undefined &&
      `timestamp < toDateTime(${Math.ceil(below / 1_000)})`,
  )}
  ORDER BY at DESC LIMIT ${max}`

export const logs = (
  source: LogSource,
  { minutes, room, level, below, max }: RowsIn & { level?: string },
) =>
  `SELECT timestamp, level, error, attributes
  FROM logs.workersLogs
  ${all(
    logsFrom(source),
    since(minutes),
    room && `attributes['room'] = ${quoted(room)}`,
    level && `level = ${quoted(level)}`,
    below !== undefined && `timestamp < '${new Date(below).toISOString()}'`,
  )}
  ORDER BY timestamp DESC LIMIT ${max}`
