import { isObject } from "@netunolabs/relay-contract"
import {
  DEFAULT_LIMITS,
  isPositive,
  type RoomLimits,
} from "@netunolabs/relay-worker/limits"
import { isMode, MODES, type Mode } from "@netunolabs/relay-worker/modes"
import {
  JURISDICTIONS,
  type Jurisdiction,
  LOCATION_HINTS,
  type LocationHint,
} from "@netunolabs/relay-worker/places"

export { DEFAULT_LIMITS, isMode, MODES, type Mode, type RoomLimits }

/** How many times a person can try to enter a room before having to wait. */
export interface Admissions {
  /** An integer, as text. Two relays of one account with the same value share the count. */
  namespaceId: string
  limit?: number
  /** In seconds. */
  period?: 10 | 60
}

/** `netuno-relay.json`: a relay, as described by the person who deploys it. */
export interface RelayConfig {
  /** The name of the Worker on Cloudflare. */
  name: string
  /** The public URL, which the tickets are made for. Default: the `workers.dev` one. */
  url?: string
  /** `relay deploy` connects the domain of `url` to the Worker. Without it, you connect it. */
  customDomain?: boolean
  /** Who keeps the rooms. Default: `embedded`. */
  upstream?: Mode
  /** Where the SDK handler is mounted, in `api`. `null` says that it does not exist yet. */
  callbackUrl?: string | null
  /** Who answers for the agents in `embedded`. */
  agentUrl?: string
  /** The origins of your apps. Without them, no browser can enter. */
  origins?: string[]
  /** The `test:` rooms, which check a deploy. Default: open. */
  testRooms?: boolean
  /** Lets you kick a person without naming the rooms. Default: on, except in `api`. */
  kickIndex?: boolean
  /** How many days `embedded` keeps what nobody writes to any more. Default: forever. */
  archiveDays?: number
  locationHint?: LocationHint
  /** To change it later is to start another relay, with empty rooms. */
  jurisdiction?: Jurisdiction
  limits?: Partial<RoomLimits>
  /** The dataset of the metrics. Without it, they are not kept. */
  metrics?: string | false
  /** Without it, only the connection limit of each room is left. */
  admissions?: Admissions | false
}

export interface Problem {
  /** The field, like `limits.docSyncMs`. Empty when it is the whole file. */
  path: string
  /** What to do. */
  message: string
}

export class ConfigError extends Error {
  readonly problems: Problem[]

  constructor(problems: Problem[]) {
    const lines = problems.map(({ path, message }) =>
      path ? `  ${path}: ${message}` : `  ${message}`,
    )
    super(["the relay config has problems:", ...lines].join("\n"))
    this.problems = problems
  }
}

type Check = (value: unknown, path: string) => Problem[]

const problem = (path: string, message: string): Problem[] => [
  { path, message },
]

const must =
  (isRight: (value: unknown) => boolean, message: string): Check =>
  (value, path) => {
    if (isRight(value)) return []
    return problem(path, value === undefined ? `missing: ${message}` : message)
  }

const oneOf = (all: readonly unknown[]): Check =>
  must(
    (value) => all.includes(value),
    `use ${all.map((one) => JSON.stringify(one)).join(", ")}`,
  )

const listOf =
  (check: Check, message: string): Check =>
  (value, path) =>
    Array.isArray(value)
      ? value.flatMap((one, i) => check(one, `${path}[${i}]`))
      : problem(path, message)

/** An object with only these fields: a wrong name would get the default without a warning. */
const objectOf =
  (checks: Record<string, Check>, required: string[] = []): Check =>
  (value, path) => {
    if (!isObject(value)) return problem(path, "use an object, between { and }")
    const given = Object.keys(value).filter((name) => value[name] !== undefined)
    return [...new Set([...required, ...given])].flatMap((name) => {
      const at = path ? `${path}.${name}` : name
      const check = Object.hasOwn(checks, name) ? checks[name] : undefined
      const known = Object.keys(checks).join(", ")
      return check
        ? check(value[name], at)
        : problem(at, `unknown field. Known fields: ${known}`)
    })
  }

const isText = (value: unknown, shape: RegExp): boolean =>
  typeof value === "string" && shape.test(value)

const isCount = (value: unknown): boolean =>
  Number.isInteger(value) && isPositive(value)

/** An encrypted URL that a path can be added to. */
function addressOf(value: unknown): URL | null {
  const url = typeof value === "string" ? URL.parse(value) : null
  if (url?.protocol !== "https:") return null
  return url.username || url.password || url.search || url.hash ? null : url
}

// The Worker compares it with `Origin` exactly: a capital letter, or port 443, would not match.
function isOrigin(value: unknown): boolean {
  const url = isText(value, /^[^,]+$/) ? URL.parse(String(value)) : null
  return !!url?.host && value === `${url.protocol}//${url.host}`
}

const HANDLER = "like https://api.acme.com/internal/relay"

const checkAdmissions = objectOf(
  {
    namespaceId: must(
      (value) => isText(value, /^[1-9]\d*$/),
      'use an integer in quotes that no other Worker of the account uses, like "1001"',
    ),
    limit: must(isCount, "use an integer greater than zero"),
    period: oneOf([10, 60]),
  },
  ["namespaceId"],
)

const CHECKS: Record<keyof RelayConfig, Check> = {
  name: must(
    (value) => isText(value, /^[a-z\d]([a-z\d-]{0,61}[a-z\d])?$/),
    "use lowercase letters, numbers and hyphens, up to 63, with no hyphen at either end",
  ),
  url: must(
    (value) => addressOf(value)?.pathname === "/",
    "use the URL of the relay, with https and no path, like https://relay.acme.com",
  ),
  customDomain: oneOf([true, false]),
  upstream: oneOf(MODES),
  callbackUrl: must(
    (value) => value === null || addressOf(value) !== null,
    `use the https URL of your app's handler, ${HANDLER}, or null if it does not exist yet`,
  ),
  agentUrl: must(
    (value) => addressOf(value) !== null,
    `use the https URL of whoever answers for the agents, ${HANDLER}`,
  ),
  origins: listOf(
    must(
      isOrigin,
      "use the origin as the browser sends it, with no path and no slash at the end, like https://app.acme.com",
    ),
    'use a list, like ["https://app.acme.com"]',
  ),
  testRooms: oneOf([true, false]),
  kickIndex: oneOf([true, false]),
  archiveDays: must(isPositive, "use a number of days greater than zero"),
  locationHint: oneOf(LOCATION_HINTS),
  jurisdiction: oneOf(JURISDICTIONS),
  limits: objectOf(
    Object.fromEntries(
      Object.keys(DEFAULT_LIMITS).map((name) => [
        name,
        must(isPositive, "use a number greater than zero"),
      ]),
    ),
  ),
  // The name goes without quotes into the SQL that reads the metrics.
  metrics: must(
    (value) => value === false || isText(value, /^[a-z_]\w*$/i),
    "use the name of the dataset, with letters, numbers and _, or false",
  ),
  admissions: (value, path) =>
    value === false ? [] : checkAdmissions(value, path),
}

const checkFields = objectOf(CHECKS, ["name"])

const ONLY_IN: [field: keyof RelayConfig, mode: Mode][] = [
  ["callbackUrl", "api"],
  ["agentUrl", "embedded"],
  ["archiveDays", "embedded"],
]

export const isWorkersDev = (hostname: string): boolean =>
  hostname.endsWith(".workers.dev")

/** What no field shows on its own. */
function clashesIn(raw: Record<string, unknown>): Problem[] {
  const { name, url, upstream: mode = "embedded", callbackUrl } = raw
  const { customDomain } = raw
  if (!isMode(mode)) return []
  const found = ONLY_IN.flatMap(([field, only]) =>
    raw[field] === undefined || mode === only
      ? []
      : problem(
          field,
          `only works with upstream "${only}", and this one is "${mode}": change the upstream or remove the field`,
        ),
  )
  if (mode === "api" && callbackUrl === undefined)
    found.push(...CHECKS.callbackUrl(undefined, "callbackUrl"))
  const host = addressOf(url)?.hostname ?? ""
  const labels = host.split(".")
  if (isWorkersDev(host) && (labels.length !== 4 || labels[0] !== name))
    found.push({
      path: "url",
      message: `on workers.dev the URL is https://<name>.<account>.workers.dev, and the name is "${name}"`,
    })
  if (customDomain === true && (url === undefined || isWorkersDev(host)))
    found.push({
      path: "customDomain",
      message:
        "only works with the url of a domain of yours, like https://relay.acme.com",
    })
  return found
}

/** Everything there is to fix, all at once. */
export const problemsIn = (raw: unknown): Problem[] => [
  ...checkFields(raw, ""),
  ...(isObject(raw) ? clashesIn(raw) : []),
]

/** Checks and returns the config, or throws a `ConfigError` with every problem. */
export function configFrom(raw: unknown): RelayConfig {
  const problems = problemsIn(raw)
  if (problems.length) throw new ConfigError(problems)
  return raw as RelayConfig
}

/** Reads the text of a `netuno-relay.json`. */
export function parseConfig(text: string): RelayConfig {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    const { message } = e as Error
    throw new ConfigError(problem("", `this is not valid JSON: ${message}`))
  }
  return configFrom(raw)
}
