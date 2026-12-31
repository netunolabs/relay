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
import { objectOf } from "../json.ts"

/** The API breaks the rule. The message says what was seen. */
export class Violation extends Error {}
/** The API refused a `turn`, which is right for one that it already had. */
export class Refused extends Violation {}
/** The connection dropped before the answer. */
export class Dropped extends Violation {}
/** Something is missing to check the rule. */
export class Skip extends Error {}

export function must(ok: boolean, why: string): asserts ok {
  if (!ok) throw new Violation(why)
}

/** What to ask of a route. */
export interface Route {
  method: "GET" | "POST"
  path: string
  body?: string
}

export const routes = {
  sync: (batch: SyncBatch): Route => ({
    ...{ method: "POST", path: "sync", body: JSON.stringify(batch) },
  }),
  snapshot: (call: SnapshotCall): Route => ({
    ...{ method: "POST", path: "snapshot", body: JSON.stringify(call) },
  }),
  turn: (request: TurnRequest): Route => ({
    ...{ method: "POST", path: "turn", body: JSON.stringify(request) },
  }),
  state: (room: string, block: Block): Route => ({
    method: "GET",
    path: `rooms/${encodeURIComponent(room)}/state?block=${encodeURIComponent(block)}`,
  }),
}

/** How a request differs from what the room would send. */
export interface Forged {
  secret?: string
  isUnsigned?: boolean
  headers?: Record<string, string>
  /** The body that goes, when it is not the one that was signed. */
  sent?: string
  signal?: AbortSignal
}

export interface Said {
  status: number
  body: string
}

/** The only 404 that the room believes: with it, it deletes its own copy. */
export const isDeleted = ({ status, body }: Said) =>
  status === 404 && objectOf(body)?.code === "not_found"

/** To the room, anything but a 200 is a refusal. It reads the reason only in a `state`. */
export const isRefused = (route: Route, said: Said) =>
  said.status !== 200 && !(nameOf(route) === "state" && isDeleted(said))

/** What the API answered, in one line. A refusal can bring a `message` with what to change. */
export function described({ status, body }: Said): string {
  if (status >= 300 && status < 400)
    return `${status}, and the relay does not follow redirects`
  const { code, message } = objectOf(body) ?? {}
  const said = [code, message].filter((v) => typeof v === "string").join(": ")
  return [`${status}`, said || body.slice(0, 200)].filter(Boolean).join(" ")
}

export const nameOf = ({ method, path }: Route) =>
  method === "GET" ? "state" : path

export const reasonOf = (e: unknown): string => {
  if (!(e instanceof Error)) return String(e)
  return e.cause ? `${e.message}: ${reasonOf(e.cause)}` : e.message
}

type Fetch = (request: Request) => Promise<Response>

/** Talks to the API as the relay does. */
export class Api {
  private readonly url: string
  private readonly secret: string
  private readonly fetch: Fetch

  constructor(url: string, secret: string, fetch: Fetch) {
    this.url = url.replace(/\/+$/, "")
    this.secret = secret
    this.fetch = fetch
  }

  async open(route: Route, forged: Forged = {}): Promise<Response> {
    const { method, path, body } = route
    const { secret = this.secret, sent = body, isUnsigned, signal } = forged
    const url = `${this.url}/${path}`
    const signed = await signedHeaders(secret, method, url, body)
    const json = { "content-type": "application/json" }
    const request = new Request(url, {
      // As the relay does: what the next URL would answer proves nothing.
      ...{ method, redirect: "manual" },
      headers: { ...(isUnsigned ? json : signed), ...forged.headers },
      ...(sent === undefined ? {} : { body: sent }),
      ...(signal ? { signal } : {}),
    })
    return this.fetch(request)
  }

  async ask(route: Route, forged: Forged = {}): Promise<Said> {
    const signal = AbortSignal.timeout(ANSWER_MS)
    try {
      const response = await this.open(route, { ...forged, signal })
      return { status: response.status, body: await response.text() }
    } catch (e) {
      const why = `\`${nameOf(route)}\` did not answer`
      if (signal.aborted) throw new Violation(`${why} in ${ANSWER_MS / 1000} s`)
      throw new Dropped(`${why}: ${reasonOf(e)}`)
    }
  }

  sync(batch: SyncBatch): Promise<SyncAnswer> {
    return this.read(routes.sync(batch), answerOf)
  }

  /** A batch that the API must keep whole. */
  async store(batch: SyncBatch): Promise<void> {
    const answer = await this.sync(batch)
    const want = { outcome: "stored", last: batch.to }
    mustBe(answer, want, `the answer to a batch of \`${batch.block}\``)
  }

  snapshot(call: SnapshotCall): Promise<SnapshotAnswer> {
    return this.read(routes.snapshot(call), snapshotAnswerOf)
  }

  state(room: string, block: Block): Promise<BlockState> {
    return this.read(routes.state(room, block), stateOf)
  }

  /** Only a 200 with something the room understands. To the room, the rest means the API is down. */
  private async read<T>(route: Route, parse: (body: string) => T | null) {
    const said = await this.ask(route)
    const why = `\`${nameOf(route)}\` answered ${described(said)}`
    must(said.status === 200, why)
    const answer = parse(said.body)
    must(answer !== null, `${why}, and the room does not accept that body`)
    return answer
  }
}

// The API picks the order of the keys: a database returns the columns in its own.
const sorted = (_key: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value

const shown = (value: unknown) => JSON.stringify(value, sorted)
const MAX_SHOWN = 300

export function mustBe(got: unknown, want: unknown, what: string) {
  const [has, wants] = [shown(got), shown(want)]
  const short = (text: string) =>
    text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text
  must(has === wants, `${what}: got ${short(has)}, not ${short(wants)}`)
}
