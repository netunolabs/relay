import { isObject } from "@netunolabs/relay-contract"
import { Problem } from "../../problem.ts"

const API = "https://api.cloudflare.com/client/v4/accounts"
const WAIT_MS = 30_000
const MAX_SAID = 300
const METRICS = "analytics_engine/sql"
const LOGS = "analytics/sql"

export type Row = Record<string, unknown>

export interface Page {
  rows: Row[]
  /** Where to ask for the next one. Null on the last. */
  cursor: string | null
}

/** Cloudflare did not answer what was asked. `status` is 0 if no answer came. */
export class CloudflareError extends Problem {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }

  get isDenied(): boolean {
    return this.status === 401 || this.status === 403
  }
}

/** What a path needs from the token. The logs are another product, with its own permission. */
function neededBy(path: string): string {
  if (path === METRICS) return "Account Analytics Read"
  if (path === LOGS)
    return "Account Analytics Read and Workers Observability Read"
  return "Workers Scripts Read"
}

const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v : [])

/** The queries of a Cloudflare account. Read-only. */
export class Cloudflare {
  readonly account: string
  /** With `#`, it also stays out of an error printed along with the object. */
  readonly #token: string

  constructor(account: string, token: string) {
    this.account = account
    this.#token = token
  }

  /** A query on the metrics, in Analytics Engine. */
  async metrics(sql: string): Promise<Row[]> {
    const { data } = await this.call(METRICS, sql)
    return rowsOf(data)
  }

  /** A query on the logs, in Workers Logs. */
  async logs(sql: string): Promise<Row[]> {
    const body = JSON.stringify({ query: sql })
    const { data } = await this.call(LOGS, body)
    return rowsOf(data)
  }

  /** One page of a REST list. */
  async list(path: string, query: Record<string, string>): Promise<Page> {
    const answer = await this.call(`${path}?${new URLSearchParams(query)}`)
    const { result, result_info: info } = answer
    const cursor = isObject(info) ? info.cursor : null
    return {
      rows: rowsOf(result),
      cursor: typeof cursor === "string" && cursor ? cursor : null,
    }
  }

  private async call(path: string, body?: string): Promise<Row> {
    const [status, text] = await this.send(path, body)
    if (status !== 200) throw this.refused(status, path, text)
    try {
      const answer: unknown = JSON.parse(text)
      if (isObject(answer)) return answer
    } catch {}
    throw new CloudflareError(status, "Cloudflare answered something else")
  }

  private async send(path: string, body?: string): Promise<[number, string]> {
    const headers = { authorization: `Bearer ${this.#token}` }
    const signal = AbortSignal.timeout(WAIT_MS)
    const post = {
      ...{ method: "POST", body },
      headers: { ...headers, "content-type": "application/json" },
    }
    try {
      const res = await fetch(`${API}/${this.account}/${path}`, {
        ...(body === undefined ? { headers } : post),
        signal,
      })
      return [res.status, await res.text()]
    } catch (e) {
      const { cause, message } = e as Error & { cause?: { code?: string } }
      const why = signal.aborted ? "it took too long" : (cause?.code ?? message)
      throw new CloudflareError(0, `cannot reach Cloudflare: ${why}`)
    }
  }

  private refused(status: number, path: string, text: string) {
    if (status === 401 || status === 403)
      return new CloudflareError(
        status,
        `Cloudflare refused CLOUDFLARE_API_TOKEN (${status}): it needs ${neededBy(path)}, in the account of CLOUDFLARE_ACCOUNT_ID`,
      )
    if (status === 429)
      return new CloudflareError(
        status,
        "Cloudflare refused because of too many queries (429): wait a minute",
      )
    const said = text.replaceAll(this.#token, "…").slice(0, MAX_SAID)
    return new CloudflareError(
      status,
      `Cloudflare did not answer the query (${status}): ${said}`,
    )
  }
}

type Env = Record<string, string | undefined>

/** The token from the environment, or throws saying what kind it must be. */
export function tokenFrom(env: Env, kind: string): string {
  const token = env.CLOUDFLARE_API_TOKEN?.trim()
  if (!token) throw new Problem(`missing CLOUDFLARE_API_TOKEN: ${kind}`)
  // `fetch` refuses such a header with an error that quotes the whole token.
  if (!/^[\x21-\x7e]+$/.test(token))
    throw new Problem(
      "CLOUDFLARE_API_TOKEN has a space, a line break or another character that a token cannot have: copy it again, on a single line",
    )
  return token
}

/** The account and the token from the environment, or throws saying what is missing. */
export function cloudflareFrom(env: Env): Cloudflare {
  const { CLOUDFLARE_ACCOUNT_ID: account } = env
  const token = tokenFrom(
    env,
    "a read-only token, with Account Analytics Read, Workers Scripts Read and Workers Observability Read",
  )
  if (!account)
    throw new Problem(
      "missing CLOUDFLARE_ACCOUNT_ID: the account that the relay is in",
    )
  if (/^[0-9a-f]{32}$/.test(account)) return new Cloudflare(account, token)
  throw new Problem(
    "CLOUDFLARE_ACCOUNT_ID is not the id of an account: it has 32 letters and numbers",
  )
}
