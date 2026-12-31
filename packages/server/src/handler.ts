import {
  type Block,
  type BlockState,
  batchOf,
  CALL_STATUS,
  isBlock,
  isRoom,
  type SnapshotAnswer,
  type SnapshotCall,
  type SyncAnswer,
  type SyncBatch,
  snapshotOf,
  type TurnLine,
  type TurnRequest,
  turnOf,
} from "@netunolabs/relay-contract"
import { MAX_CALL_BYTES, readCall } from "@netunolabs/relay-contract/calls"
import { isRefusal } from "./error.ts"
import { objectOf } from "./json.ts"
import { linesOf } from "./lines.ts"
import { refuse } from "./refuse.ts"

export type Eventually<T> = T | Promise<T>

/**
 * Why the agent will not answer: the screen shows the code. With `unavailable`, the room tries two
 * more times, unless a generator returned it.
 */
export interface TurnRefusal {
  code: string
}

/**
 * What the relay asks of the app. In `embedded`, only `turn`. What a function throws goes up to whoever
 * mounted the handler, and the room retries on a 5xx.
 */
export interface RelayHandlers {
  /** What the database has of the block. An unused one comes back empty, and `null` is only for a deleted one. */
  state?(ask: { room: string; block: Block }): Eventually<BlockState | null>
  /** Keeps the entries of a block. `judge` says what to answer. */
  sync?(batch: SyncBatch): Eventually<SyncAnswer>
  /** Keeps the doc up to an entry, or gives `null` if that entry has not arrived: it comes back later. */
  snapshot?(call: SnapshotCall): Eventually<SnapshotAnswer | null>
  /**
   * An agent answers. Without a `finish`, an `error` or a `mark` to go on from, the answer is left
   * interrupted. The `ping`s go out on their own.
   */
  turn?(
    /**
     * The questions come from `questionsOf`, not always the last of `messages`. With `after`, the
     * answer has started: go on from the mark, and do not charge again.
     */
    request: TurnRequest,
    /**
     * Aborts when the room hangs up. With `mark`, the agent goes on, as the room can come back: it
     * stops on the message with the `turn` id, in `sync` or `messages`.
     */
    signal: AbortSignal,
  ): Eventually<AsyncIterable<TurnLine> | TurnRefusal>
}

export type RelayHandler = (request: Request) => Promise<Response>

const ROUTE = /\/(?:(sync|snapshot|turn)|rooms\/([^/]+)\/state)$/

// A proxy that compresses or joins the answer would hold the first line.
const STREAMED = {
  "content-type": "application/x-ndjson",
  "cache-control": "no-store, no-transform",
  "x-accel-buffering": "no",
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return ""
  }
}

class Desk {
  private readonly app: RelayHandlers

  constructor(app: RelayHandlers) {
    this.app = app
  }

  async state(room: string, block: string | null): Promise<Response> {
    // `not_found` would say that the block was deleted.
    if (!this.app.state) return refuse("disabled")
    if (!isRoom(room) || !isBlock(block)) return refuse("bad_request")
    const kept = await this.app.state({ room, block })
    return kept ? Response.json(kept) : refuse("not_found")
  }

  async sync(body: string): Promise<Response> {
    if (!this.app.sync) return refuse("disabled")
    const batch = batchOf(body)
    if (!batch) return refuse("bad_request")
    return Response.json(await this.app.sync(batch))
  }

  async snapshot(body: string): Promise<Response> {
    if (!this.app.snapshot) return refuse("not_found")
    const call = snapshotOf(body)
    if (!call) return refuse("bad_request")
    const answer = await this.app.snapshot(call)
    return answer ? Response.json(answer) : refuse("gap")
  }

  async turn(body: string, connection: AbortSignal): Promise<Response> {
    if (!this.app.turn) return refuse("not_found")
    const asked = turnOf(objectOf(body) ?? {})
    if (!asked) return refuse("bad_request")
    const cut = new AbortController()
    const hangUp = () => cut.abort()
    const letGo = () => connection.removeEventListener("abort", hangUp)
    connection.addEventListener("abort", hangUp)
    if (connection.aborted) hangUp()
    const said = await this.app.turn(asked, cut.signal)
    if (!("code" in said))
      return new Response(linesOf(said, cut, letGo), { headers: STREAMED })
    letGo()
    const { code } = said
    const status = isRefusal(code) ? CALL_STATUS[code] : 409
    return Response.json({ code }, { status })
  }
}

/** Serves the routes of the contract, by the end of the path: what comes before is up to whoever mounted it. */
export function handlerOf(secrets: string, app: RelayHandlers): RelayHandler {
  const desk = new Desk(app)
  return async (request) => {
    const { pathname, searchParams } = new URL(request.url)
    const [, action, room] = ROUTE.exec(pathname) ?? []
    if (!action && !room) return refuse("not_found")
    if (request.method !== (room ? "GET" : "POST")) return refuse("bad_method")
    const call = await readCall(secrets, request, MAX_CALL_BYTES.api)
    if (call.refused) return refuse(call.refused)
    if (room) return desk.state(decoded(room), searchParams.get("block"))
    if (action === "sync") return desk.sync(call.body)
    if (action === "snapshot") return desk.snapshot(call.body)
    return desk.turn(call.body, request.signal)
  }
}
