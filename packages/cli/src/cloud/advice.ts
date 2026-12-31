import type { RelayConfig } from "../config.ts"
import type { Failure } from "./wrangler.ts"

interface Rule {
  codes?: number[]
  says?: RegExp
  /** What to do. */
  way: string
}

const LOGIN =
  "you are not signed in to your Cloudflare account: run `npx wrangler login`, or put a CLOUDFLARE_API_TOKEN that can edit Workers in the environment"

// In search order: what the code does not say, the sentence from wrangler does.
const RULES: Rule[] = [
  {
    says: /could not be reached|network problem|fetch failed/i,
    way: "it could not reach Cloudflare: check the network and the proxy, and run it again",
  },
  {
    says: /more than one account/i,
    way: "your login sees more than one account: choose one with CLOUDFLARE_ACCOUNT_ID in the environment. `npx wrangler whoami` lists the ones it sees",
  },
  {
    codes: [9106, 9109, 10000, 10001],
    says: /no credentials were found|CLOUDFLARE_API_TOKEN|auth token has expired|not logged in|not authenticated/i,
    way: LOGIN,
  },
  {
    codes: [10063],
    says: /register a workers\.dev subdomain/i,
    way: "your account has no workers.dev subdomain yet: choose one at https://dash.cloudflare.com/?to=/:account/workers/onboarding and run it again. With a domain of yours, set `url` and `customDomain` in netuno-relay.json",
  },
  {
    codes: [10037],
    way: "your account reached the Workers limit of its plan, which is 100 on Free: delete one that you do not use, or change the plan",
  },
  {
    codes: [10089],
    says: /enable analytics engine/i,
    way: "your account has not turned on Analytics Engine, which keeps the metrics: turn it on at https://dash.cloudflare.com/?to=/:account/workers/analytics-engine, or remove `metrics` from netuno-relay.json",
  },
]

const HALF =
  "the new version is deployed and workers.dev is closed, but the domain did not connect. Check that it belongs to a zone of this account, and run it again. To go back to workers.dev, remove `url` and `customDomain` from netuno-relay.json, and run `npx @netunolabs/relay deploy`"

/** The version was deployed and only the domain failed: wrangler does it last, and never rolls back. */
export const isHalfDone = (
  failure: Failure | null,
  { customDomain }: Pick<RelayConfig, "customDomain">,
): boolean =>
  !!customDomain && /only partially updated/i.test(failure?.message ?? "")

/** What to do about this wrangler failure. Null when only its own message helps. */
export function adviceFor(
  failure: Failure | null,
  config: Pick<RelayConfig, "customDomain">,
): string | null {
  if (!failure) return null
  // Before the rules: this message carries the reason too, and one of them could match it.
  if (isHalfDone(failure, config)) return HALF
  const { code, message } = failure
  const rule = RULES.find(
    ({ codes, says }) =>
      (code !== null && codes?.includes(code)) || says?.test(message),
  )
  return rule?.way ?? null
}
