import { isObject } from "@netunolabs/relay-contract"
import { isWorkersDev } from "../config.ts"
import { Problem } from "../problem.ts"
import { type Answer, askFresh } from "./smoke/steady.ts"

/** What a relay says about itself at `/healthz`. */
export interface Live {
  version: string
  release: string
  mode: string
  /** The variable that is missing or invalid. */
  flaw: string | null
}

// A new domain waits for its certificate, and a new `workers.dev` URL takes up to 2 min.
const LIMIT_MS = 240_000
const EVERY_MS = 1_000

const said = (error: unknown): string => {
  const { message, cause } = error as Error
  // A refused connection has no message.
  return (
    (cause instanceof Error ? cause.message : message) ||
    "nothing answers there"
  )
}

function liveIn({ status, body }: Answer): Live | string {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {}
  if (status !== 200 || !isObject(json) || typeof json.version !== "string")
    return status === 429 || /\b1027\b/.test(body)
      ? "the account is over the daily request limit of the Free plan"
      : `what answered is not a relay (${status})`
  const { version, release, mode, flaw } = json
  return {
    ...{ version, release: `${release}`, mode: `${mode}` },
    flaw: flaw ? `${flaw}` : null,
  }
}

/** The relay at this URL, or why it is not known. */
export async function liveAt(url: string): Promise<Live | string> {
  try {
    return liveIn(await askFresh(new URL("/healthz", url).href))
  } catch (e) {
    return said(e)
  }
}

/** What to do when the URL does not reach the relay. */
function wayTo(url: string, customDomain: boolean): string {
  const { hostname } = new URL(url)
  if (isWorkersDev(hostname))
    return `A new workers.dev URL can take a few minutes: run \`npx @netunolabs/relay smoke ${url}\` in a while`
  return customDomain
    ? `A new domain waits for its certificate: check that ${hostname} is under Domains, in the Worker, and run \`npx @netunolabs/relay smoke ${url}\``
    : `The deploy does not connect a domain on its own: connect ${hostname} to the Worker in the dashboard or in Terraform, or put "customDomain": true in netuno-relay.json`
}

interface Wait {
  /** The Worker's. */
  name: string
  url: string
  version: string
  customDomain?: boolean | undefined
  isStopped?: () => boolean
  limit?: number
  every?: number
}

/** Waits for the URL to answer with this version. Returns null if someone asked to stop. */
export async function awaitVersion(ask: Wait): Promise<Live | null> {
  const { url, version, limit = LIMIT_MS, every = EVERY_MS } = ask
  const end = performance.now() + limit
  while (!ask.isStopped?.()) {
    const live = await liveAt(url)
    if (typeof live === "object" && live.version === version) return live
    if (performance.now() >= end) {
      const got =
        typeof live === "string"
          ? `${live}. ${wayTo(url, ask.customDomain ?? false)}`
          : `it still runs ${live.version}. Another deploy may have gone ahead of this one: see it with \`npx wrangler deployments list --name ${ask.name}\``
      throw new Problem(
        `version ${version} was deployed, and ${url} did not answer with it in time: ${got}`,
      )
    }
    await new Promise((done) => setTimeout(done, every))
  }
  return null
}
