import type { RelayConfig } from "../config.ts"
import { appEnvOf, ciEnvOf } from "./keys.ts"
import type { Learned } from "./learn.ts"
import { FILE, type Saved } from "./saved.ts"
import { currentOf, minutesTo, stepOf } from "./swap.ts"

type Config = Partial<RelayConfig>

/** The lines of a `.env`. */
export const envLines = (env: Record<string, string>): string[] =>
  Object.entries(env).map(([name, value]) => `${name}='${value}'`)

const CI =
  "If your CI deploys, change its secrets first: npx @netunolabs/relay keys show --ci"

/** Why the folder may not know which keys are live, or null. */
export function doubtIn({ saved, known, url }: Learned): string | null {
  if (known.is === "known") return null
  if (known.is === "stranger")
    return `The relay at ${url} does not know the \`secret\` of this folder. If another computer deployed it, bring the ${FILE} from there. If a rollback brought the old secret back, use both: <new>,<old>`
  if (url) return `Could not ask ${url} which keys it accepts: ${known.why}`
  const [old, fresh] = saved.keys
  if (!fresh && old.landed !== undefined && !saved.dropped.length) return null
  return "This folder does not know the URL of the relay, to ask which keys it accepts. If it is already live, put its `url` in netuno-relay.json, with the `name` and the `origins`"
}

/** Where the swap is, and what to run now. */
export function nextLines(saved: Saved, now = Date.now()): string[] {
  const gone = saved.dropped.map(({ kid }) => kid).join(", ")
  if (!gone) return swapLines(saved, now)
  const pending = [
    `The live relay may still accept ${gone}, already removed from here, until the next deploy: npx @netunolabs/relay deploy, with --immediate if it leaked`,
    CI,
  ]
  return saved.keys[1]
    ? [...new Set([...pending, ...swapLines(saved, now)])]
    : pending
}

function swapLines(saved: Saved, now: number): string[] {
  const [old, fresh] = saved.keys
  if (!fresh)
    return old.landed === undefined
      ? ["Now deploy the relay with it: npx @netunolabs/relay deploy"]
      : ["No key swap under way. To start one: npx @netunolabs/relay keys add"]
  const step = stepOf(saved, now)
  const names = `from ${old.jwk.kid} to ${fresh.jwk.kid}`
  switch (step.at) {
    case "deploy":
      return [
        `Swap ${names}, step 1 of 3: deploy the new one next to the old one, with npx @netunolabs/relay deploy`,
        CI,
      ]
    case "spread":
      return [
        `Swap ${names}, step 1 of 3: the new one is deployed, and every room accepts it in ${minutesTo(step.until, now)}. Then: npx @netunolabs/relay keys show`,
      ]
    case "switch":
      return [
        `Swap ${names}, step 2 of 3: put the new one on your app's server, with what npx @netunolabs/relay keys show prints`,
      ]
    case "renew":
      return [
        `Swap ${names}, step 3 of 3: some people may still be inside with the old one. In ${minutesTo(step.until, now)}, if your app already signs with the new one: npx @netunolabs/relay keys drop ${old.jwk.kid}`,
      ]
    default:
      return [
        `Swap ${names}, step 3 of 3: if your app has signed with the new one for more than 75 minutes, npx @netunolabs/relay keys drop ${old.jwk.kid}`,
      ]
  }
}

/** The same, after saying why it may not be everything. */
export const linesWith = (saved: Saved, doubt: string | null): string[] => [
  ...(doubt ? [`${doubt}. What follows is only what this folder knows`] : []),
  ...nextLines(saved),
]

const raw = (name: string, value = "") => [`  ${name}`, `  ${value}`, ""]

/** What a person reads the first time, with each value ready to paste. */
export function welcome(saved: Saved, config: Config): string[] {
  const app = appEnvOf(saved, currentOf(saved), config)
  const { TICKET_PUBLIC_KEYS, INTERNAL_SECRET } = ciEnvOf(saved, config)
  return [
    `The keys of this relay are in ${FILE}, outside git. Keep a copy in a password manager`,
    "",
    "On your app's server, and never in the browser:",
    "",
    ...envLines(app),
    ...(app.RELAY_URL
      ? []
      : ["", "RELAY_URL is the URL that the deploy will print"]),
    "",
    "If you deploy with the Cloudflare button, the form asks for:",
    "",
    ...raw("TICKET_PUBLIC_KEYS", TICKET_PUBLIC_KEYS),
    ...raw("INTERNAL_SECRET", INTERNAL_SECRET),
    "On the command line, the next step is: npx @netunolabs/relay deploy",
  ]
}
