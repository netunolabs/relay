import { isObject } from "@netunolabs/relay-contract"
import { tokenFrom } from "../../inspect/cloud/cloudflare.ts"
import { Problem } from "../../problem.ts"

const API = "https://api.cloudflare.com/client/v4/accounts"
const WAIT_MS = 30_000
const MAX_SAID = 300
/** The code for a token that can create an alert, but cannot read the log behind it. */
const NO_LOGS = 17203
const NEEDS =
  "a token with Notifications Edit and Workers Observability Read, in the account of CLOUDFLARE_ACCOUNT_ID"

/** What is sent to Cloudflare, without the fields it adds. */
export interface PolicyBody {
  name: string
  description: string
  alert_type: string
  enabled: boolean
  filters: Record<string, string[]>
  /** Who gets it, by channel: `email`, `webhooks` and `pagerduty`. */
  mechanisms: Record<string, { id: string }[]>
}

export interface Policy extends PolicyBody {
  id: string
}

interface Answer {
  result?: unknown
  errors?: { code?: number; message?: string }[]
}

const isPolicy = (v: unknown): v is Policy =>
  isObject(v) && typeof v.id === "string" && typeof v.name === "string"

/** The alerts of a Cloudflare account. */
export class Policies {
  private readonly account: string
  /** With `#`, it also stays out of an error printed along with the object. */
  readonly #token: string

  constructor(account: string, token: string) {
    this.account = account
    this.#token = token
  }

  async all(): Promise<Policy[]> {
    const { result } = await this.call("GET")
    if (!Array.isArray(result))
      throw new Problem("Cloudflare did not return the list of alerts")
    return result.filter(isPolicy)
  }

  async create(body: PolicyBody): Promise<void> {
    await this.call("POST", "", body)
  }

  async update(id: string, body: PolicyBody): Promise<void> {
    await this.call("PUT", `/${encodeURIComponent(id)}`, body)
  }

  private async call(
    method: string,
    path = "",
    body?: PolicyBody,
  ): Promise<Answer> {
    const url = `${API}/${this.account}/alerting/v3/policies${path}`
    const signal = AbortSignal.timeout(WAIT_MS)
    let res: Response
    let said: string
    try {
      res = await fetch(url, {
        ...{ method, signal },
        headers: {
          authorization: `Bearer ${this.#token}`,
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      said = await res.text()
    } catch (e) {
      const { cause, message } = e as Error & { cause?: { code?: string } }
      const why = signal.aborted ? "it took too long" : (cause?.code ?? message)
      throw new Problem(`cannot reach Cloudflare: ${why}`)
    }
    const answer = answerOf(said)
    if (res.ok && answer) return answer
    throw this.refused(res.status, said, answer?.errors ?? [])
  }

  private refused(status: number, said: string, errors: Answer["errors"] = []) {
    const isBlind = errors.some(({ code }) => code === NO_LOGS)
    if (status === 401 || status === 403 || isBlind)
      return new Problem(
        `Cloudflare refused CLOUDFLARE_API_TOKEN (${status}): the alerts need ${NEEDS}`,
      )
    const why = said.replaceAll(this.#token, "…").slice(0, MAX_SAID)
    return new Problem(`Cloudflare refused the alert (${status}): ${why}`)
  }
}

function answerOf(text: string): Answer | null {
  try {
    const answer: unknown = JSON.parse(text)
    return isObject(answer) ? answer : null
  } catch {
    return null
  }
}

/** The account and the token from the environment, or throws saying what is missing. */
export function policiesFrom(
  env: Record<string, string | undefined>,
): [policies: Policies, account: string] {
  const { CLOUDFLARE_ACCOUNT_ID: account } = env
  const token = tokenFrom(env, NEEDS)
  if (!account || !/^[0-9a-f]{32}$/.test(account))
    throw new Problem(
      "CLOUDFLARE_ACCOUNT_ID is missing or invalid: an account id has 32 letters and numbers",
    )
  return [new Policies(account, token), account]
}
