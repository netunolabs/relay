import { ReadableStream } from "node:stream/web"
import { setTimeout as sleep } from "node:timers/promises"
import type { Route } from "./routes.ts"

export interface Fault {
  /** Answers 503 and does nothing. */
  down?: boolean
  /** Waits this long before it starts. */
  slowMs?: number
  /** Does what was asked, and the connection drops before the answer. */
  lost?: boolean
  /** Lets this many pieces of each answer through, and the connection drops midway in the next. */
  cutAfter?: number
}

const FLUSH_MS = 50

/** `*` applies to the routes without a fault of their own. */
export type FaultAt = Route | "*"

export type Faults = Map<FaultAt, Fault>

async function* startOf(body: AsyncIterable<Uint8Array>, count: number) {
  let left = count
  for await (const piece of body) {
    if (left--) {
      yield piece
      continue
    }
    yield piece.subarray(0, piece.length / 2)
    // A connection that drops takes along what has not left yet.
    await sleep(FLUSH_MS)
    throw new Error("the connection dropped, because a scenario asked")
  }
}

function cutShort({ body, status, headers }: Response, after: number) {
  const pieces = startOf((body ?? []) as AsyncIterable<Uint8Array>, after)
  const some = ReadableStream.from(pieces) as unknown as BodyInit
  return new Response(some, { status, headers })
}

/** Takes a request through the fault of its route. With no answer, the connection must drop. */
export async function through(
  faults: Faults,
  route: Route,
  signal: AbortSignal,
  work: () => Promise<Response>,
): Promise<Response | null> {
  const { down, slowMs, lost, cutAfter } =
    faults.get(route) ?? faults.get("*") ?? {}
  if (slowMs) await sleep(slowMs, undefined, { signal })
  if (down) return new Response(null, { status: 503 })
  const response = await work()
  if (lost) return null
  return cutAfter === undefined ? response : cutShort(response, cutAfter)
}
