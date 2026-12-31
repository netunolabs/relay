import { setTimeout as sleep } from "node:timers/promises"
import type { Room } from "@netunolabs/relay-client"
import { type How, Measured } from "./steps.ts"

/** When the p95 of the plain events is above this, we measured the network and not the relay. */
const NETWORK_MS = 200
/** What the relay may add to the plain network when a time limit is missed. */
const RELAY_MS = 100
const LOST_MS = 5_000

/** The value below which this share of the list is, or zero for an empty list. */
export function percentile(all: readonly number[], share: number): number {
  const sorted = [...all].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0
}

/** The time between two keys of someone typing. */
export const beat = () => sleep(90 + Math.random() * 130)

interface Timing {
  p50: number
  p95: number
  max: number
  most?: number
}

/** Many samples of one thing, in ms, and the limit for its p95, if there is one. */
export interface Measure {
  what: string
  all: readonly number[]
  most?: number
}

export interface Round {
  measures: Measure[]
  /** What another machine measured, already summed up. */
  spreads?: Record<string, Timing>
  /** What else is worth keeping in the file. */
  more?: Record<string, unknown>
}

const tenth = (ms: number) => Math.round(ms * 10) / 10

function timingOf({ what, all, most }: Measure): Timing & { n: number } {
  if (!all.length) throw new Error(`nobody measured: ${what}`)
  const [p50, p95, max] = [0.5, 0.95, 1].map((share) =>
    tenth(percentile(all, share)),
  ) as [number, number, number]
  return { n: all.length, p50, p95, max, ...(most ? { most } : {}) }
}

/** How long this takes. What gets lost counts as the time we wait for it. */
async function took(work: () => Promise<unknown>): Promise<number> {
  const began = performance.now()
  const isDone = await Promise.race([
    work().then(
      () => true,
      () => false,
    ),
    sleep(LOST_MS, false, { ref: false }),
  ])
  return isDone ? performance.now() - began : LOST_MS
}

/**
 * The plain network, next to what is measured: an event from one screen to another, which the
 * room passes on and does not keep.
 */
export class Echo {
  readonly all: number[] = []
  /** At the same moment, a request that the edge answers without the room. */
  readonly edge: number[] = []
  private readonly from: Room
  private readonly url: string
  private readonly heard = new Map<unknown, () => void>()

  constructor(from: Room, to: Room, relayUrl: string) {
    this.from = from
    this.url = `${relayUrl}/healthz`
    to.onEvent.add((event) => this.heard.get(event)?.())
  }

  async once() {
    const id = crypto.randomUUID()
    const arrive = () =>
      new Promise<void>((done) => {
        this.heard.set(id, done)
        this.from.broadcast(id)
      })
    const signal = AbortSignal.timeout(LOST_MS)
    const answer = () => fetch(this.url, { signal }).then((res) => res.text())
    const [all, edge] = await Promise.all([took(arrive), took(answer)])
    this.all.push(all)
    this.edge.push(edge)
    this.heard.delete(id)
  }

  async times(count: number) {
    for (let i = 0; i < count; i++) await this.once()
  }
}

interface Rules {
  /** When false, nothing fails: the numbers only show up. */
  isFull: boolean
}

export type Network = Pick<Echo, "all" | "edge">

/** Whether the limits held and, if not, whose fault it was: the network or the relay. */
function howOf(timings: Timing[], { all, edge }: Network): How {
  const pure = percentile(all, 0.95)
  const beyond = percentile(all, 0.5) - percentile(edge, 0.5)
  // A bad network delays some of the events. With the edge near and half of them late, it is the room.
  if (beyond > NETWORK_MS) return "failed"
  if (pure > NETWORK_MS) return "void"
  const late = timings.filter(({ p95, most }) => most && p95 > most)
  if (!late.length) return "ok"
  return late.some(({ p95 }) => p95 - pure > RELAY_MS) ? "failed" : "void"
}

/** What these measures prove. */
export function judge(
  { measures, spreads = {}, more = {} }: Round,
  { isFull, network = { all: [], edge: [] } }: Rules & { network?: Network },
): Measured {
  const beside = [
    { what: "plain network", all: network.all },
    { what: "to the edge only", all: network.edge },
  ].filter(({ all }) => all.length)
  const mine = [...measures, ...beside].map((measure): [string, Timing] => [
    measure.what,
    timingOf(measure),
  ])
  const timings = { ...Object.fromEntries(mine), ...spreads }
  const how = isFull ? howOf(Object.values(timings), network) : "ok"
  const note = Object.entries(timings).map(
    ([what, { p50, p95, most }]) =>
      `${what} ${p50} and ${p95}${most ? ` of ${most}` : ""}`,
  )
  return new Measured(how, `p50 and p95: ${note.join(", ")}`, {
    ...timings,
    ...more,
  })
}

/** Measures with the plain network alongside. When it is bad, a failure midway does not count. */
export async function measured(
  { isFull }: Rules,
  network: Echo,
  work: () => Promise<Round>,
): Promise<Measured> {
  try {
    return judge(await work(), { isFull, network })
  } catch (e) {
    const { how, note, numbers } = judge({ measures: [] }, { isFull, network })
    if (how === "ok") throw e
    const error = (e as Error).message
    return new Measured(how, `${note}; ${error}`, { ...numbers, error })
  }
}
