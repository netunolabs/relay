import { isObject, isRoom } from "@netunolabs/relay-contract"
import type { Line } from "../local/logs.ts"
import {
  type LogRow,
  type LogsAsk,
  MAX_LOGS,
  type MetricRow,
  type Rows,
} from "./protocol.ts"
import { Tape } from "./tape.ts"

type Fields = Record<string, unknown>

const MAX_MESSAGE = 20_000
/** What the Worker repeats in the log of each metric, with `DEBUG` on. */
const MEASURE = "measure"

interface Sum extends Omit<MetricRow, "ms"> {
  total: number
  most: number
}

function fieldsOf(message: string): Fields | null {
  try {
    const parsed: unknown = JSON.parse(message)
    return isObject(parsed) && typeof parsed.ev === "string" ? parsed : null
  } catch {
    return null
  }
}

const number = (v: unknown): number => (typeof v === "number" ? v : 0)

function sumInto(sums: Map<string, Sum>, fields: Fields, at: number) {
  const of = String(fields.of)
  const sum = sums.get(of) ?? {
    ...{ of, times: 0, count: 0, age: 0, outcomes: {}, at },
    ...{ total: 0, most: 0 },
  }
  sums.set(of, sum)
  const [ms, outcome] = [number(fields.ms), String(fields.outcome ?? "")]
  sum.times++
  sum.count += number(fields.count)
  sum.total += ms
  sum.most = Math.max(sum.most, ms)
  sum.age = Math.max(sum.age, number(fields.age))
  sum.at = at
  if (outcome)
    sum.outcomes = {
      ...sum.outcomes,
      [outcome]: (sum.outcomes[outcome] ?? 0) + 1,
    }
}

const metricOf = ({ total, most, ...sum }: Sum): MetricRow => ({
  ...sum,
  ms: { mean: total / sum.times, most },
})

/** What the Worker wrote to the console: the events, and the measures added up by name. */
export class Logbook {
  private readonly tape = new Tape<LogRow>(MAX_LOGS)
  private readonly sums = new Map<string, Sum>()

  get last(): number {
    return this.tape.last
  }

  hear({ level, message }: Line, at = Date.now()) {
    const all = fieldsOf(message)
    const { ev = null, room: named, version: _, ...fields } = all ?? {}
    const room = isRoom(named) ? named : null
    if (ev === MEASURE) return sumInto(this.sums, fields, at)
    this.tape.add((n) => ({
      ...{ n, at, level, ev: ev === null ? null : String(ev), room },
      message: message.slice(0, MAX_MESSAGE),
      fields: all && fields,
    }))
  }

  since(n: number): LogRow[] {
    return this.tape.since(n)
  }

  rows(ask: LogsAsk): Rows<LogRow> {
    const { room, level } = ask
    return this.tape.rows(
      ask,
      (row) =>
        (room === undefined || row.room === room) &&
        (level === undefined || row.level === level),
    )
  }

  metrics(): MetricRow[] {
    return [...this.sums.values()]
      .map(metricOf)
      .sort((a, b) => (a.of < b.of ? -1 : 1))
  }
}
