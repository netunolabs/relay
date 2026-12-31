import {
  ANSWER_MS,
  answerOf,
  type Block,
  type BlockState,
  type SnapshotAnswer,
  type SnapshotCall,
  type SyncAnswer,
  type SyncBatch,
  snapshotAnswerOf,
  stateOf,
  type TurnRequest,
} from "@netunolabs/relay-contract"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { type Upstream, UpstreamError } from "./upstream.ts"

type Method = "GET" | "POST"

function codeOf(body: string): unknown {
  try {
    return (JSON.parse(body) as { code?: unknown } | null)?.code
  } catch {
    return null
  }
}

/** An answer that does not work. The reason is for the log. */
function unusable(what: string, status: number): UpstreamError {
  const isRedirect = status >= 300 && status < 400
  const hint = isRedirect ? ": the relay does not follow redirects" : ""
  return new UpstreamError(status, `${what} ${status}${hint}`)
}

/** Your app's API. The relay only knows its URL, where the handler is, and the secret. */
export class Remote implements Upstream {
  private readonly room: string
  private readonly url: string
  private readonly secrets: string

  constructor(room: string, url: string, secrets: string) {
    this.room = room
    this.url = url
    this.secrets = secrets
  }

  async state(block: Block): Promise<BlockState | null> {
    const room = encodeURIComponent(this.room)
    const path = `rooms/${room}/state?block=${encodeURIComponent(block)}`
    const { status, body } = await this.call("GET", path)
    // A 404 from a wrong URL does not carry the code: that one gets fixed, and it is worth trying
    // again.
    if (status === 404 && codeOf(body) === "not_found") return null
    const state = status === 200 ? stateOf(body) : null
    if (!state) throw unusable("state", status)
    return state
  }

  async sync(batch: SyncBatch): Promise<SyncAnswer> {
    const { status, body } = await this.call("POST", "sync", batch)
    const answer = status === 200 ? answerOf(body) : null
    const isShort = answer?.outcome === "stored" && answer.last < batch.to
    if (!answer || isShort) throw unusable("status", status)
    return answer
  }

  async snapshot(call: SnapshotCall): Promise<SnapshotAnswer> {
    const { status, body } = await this.call("POST", "snapshot", call)
    const answer = status === 200 ? snapshotAnswerOf(body) : null
    if (!answer) throw unusable("status", status)
    return answer
  }

  turn(request: TurnRequest, signal: AbortSignal): Promise<Response> {
    return this.request("POST", "turn", request, signal)
  }

  private async request(
    method: Method,
    path: string,
    payload: unknown,
    signal: AbortSignal,
  ): Promise<Response> {
    const url = `${this.url}/${path}`
    const body = payload === undefined ? undefined : JSON.stringify(payload)
    const headers = await signedHeaders(this.secrets, method, url, body)
    // A redirect would take the body and the signature to another URL.
    const init = { method, headers, redirect: "manual", signal } as const
    return fetch(url, { ...init, ...(body ? { body } : {}) })
  }

  // `AbortSignal.timeout` cannot be cancelled: it would keep the room awake until the deadline,
  // even with the answer in hand.
  private async call(method: Method, path: string, payload?: unknown) {
    const cut = new AbortController()
    const timer = setTimeout(() => cut.abort(new Error("timeout")), ANSWER_MS)
    try {
      const res = await this.request(method, path, payload, cut.signal)
      return { status: res.status, body: await res.text() }
    } finally {
      clearTimeout(timer)
    }
  }
}
