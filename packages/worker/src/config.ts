import { isLoopback, isObject, LOOPBACK } from "@netunolabs/relay-contract"
import { isPublicX } from "@netunolabs/relay-contract/ticket"
import { version as release } from "../package.json"
import type { Env } from "./env.ts"
import { isPositive, limitsOf, type RoomLimits } from "./limits.ts"
import { MODES, type Mode } from "./modes.ts"
import {
  JURISDICTIONS,
  type Jurisdiction,
  LOCATION_HINTS,
  type LocationHint,
} from "./places.ts"

const DAY_MS = 86_400_000

/** The relay's door, at the URL someone came to. */
export interface Door {
  /** Who a ticket may have been made for. */
  audiences: string[]
  /** Whether it refuses whoever arrives without encryption. */
  isSecure: boolean
  isAllowed(origin: string): boolean
}

/** What this relay is, read once and checked. The URLs do not end in a slash. */
export interface Config {
  /** `null` if `UPSTREAM` is invalid: a guess would send what people write to the wrong place. */
  mode: Mode | null
  doorAt(asked: URL): Door
  /** The `PUBLIC_URL`. `null` if the URL of each request counts. */
  publicUrl: string | null
  callbackUrl: string
  agentUrl: string
  hasTestRooms: boolean
  /** Whether an index by person knows the rooms of whoever is kicked. */
  hasKickIndex: boolean
  /** How long what is kept here lasts after the last write. `null` if it never expires. */
  retentionMs: number | null
  locationHint: LocationHint | null
  jurisdiction: Jurisdiction | null
  limits: RoomLimits
  /** The name of this version in the logs and metrics. */
  version: string
  /** The version number of the package. */
  release: string
  debug: boolean
  /**
   * Only the valid ones: an invalid key next to them does not throw out whoever entered with a
   * good one.
   */
  ticketKeys: string
  /** The names of those keys. */
  kids: string[]
  /** If empty, the relay answers no calls. */
  internalSecret: string
  callbackSecret: string
  /** The variable that is missing or invalid, and without which nobody enters. */
  flaw: keyof Env | null
  /** The one that only closes the rooms that are not test rooms. */
  roomFlaw: keyof Env | null
}

// Written without quotes in the JSON, a variable arrives as a number, a boolean or an object.
function textOf(raw: unknown): string {
  if (raw === undefined || raw === null) return ""
  return typeof raw === "string" ? raw.trim() : JSON.stringify(raw)
}

const listOf = (raw: unknown): string[] =>
  textOf(raw)
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean)

const withoutSlash = (address: string) => address.replace(/\/+$/, "")

function urlOf(raw: unknown): URL | null {
  const url = URL.parse(textOf(raw))
  const isPlain = url && !url.username && !url.password
  return isPlain && /^https?:$/.test(url.protocol) ? url : null
}

/** A URL that a path is added to. */
function baseOf(raw: unknown): string {
  const url = urlOf(raw)
  if (!url || url.search || url.hash) return ""
  return withoutSlash(url.origin + url.pathname)
}

function audiencesOf(url: URL): string[] {
  if (!isLoopback(url)) return [url.origin]
  const port = url.port && `:${url.port}`
  const hosts = new Set([...LOOPBACK, url.hostname])
  return [...hosts].map((host) => `${url.protocol}//${host}${port}`)
}

function isKey(key: unknown): key is { kid: string } {
  if (!isObject(key)) return false
  const { kid, kty, crv, x, kinds = [] } = key
  return (
    typeof kid === "string" &&
    kid !== "" &&
    kty === "OKP" &&
    crv === "Ed25519" &&
    isPublicX(x) &&
    Array.isArray(kinds) &&
    kinds.every((kind) => typeof kind === "string")
  )
}

function keysIn(raw: unknown): unknown[] {
  try {
    const { keys } = JSON.parse(textOf(raw)) as { keys?: unknown }
    return Array.isArray(keys) ? keys : []
  } catch {
    return []
  }
}

const isSet = (raw: unknown): boolean => textOf(raw) !== ""

const oneOf = <T extends string>(all: readonly T[], raw: unknown): T | null =>
  all.find((one) => one === textOf(raw)) ?? null

const firstOf = <Name extends keyof Env>(
  flaws: Record<Name, boolean>,
): Name | null =>
  (Object.keys(flaws) as Name[]).find((name) => flaws[name]) ?? null

// Without `PUBLIC_URL`, the URL of the request counts: Cloudflare only gives the Worker a host
// bound to it, and a ticket made for another does not match.
const doorOf =
  (env: Env) =>
  (asked: URL): Door => {
    const said = urlOf(env.PUBLIC_URL)
    const url = said ?? asked
    const isLocal = isLoopback(url)
    const origins = listOf(env.ALLOWED_ORIGINS).map(withoutSlash)
    return {
      audiences: audiencesOf(url),
      isSecure: said ? said.protocol === "https:" : !isLocal,
      isAllowed: (origin) =>
        origins.includes(origin) || (isLocal && isLoopback(URL.parse(origin))),
    }
  }

/** Who the relay asks for something, and what is missing to ask. */
function calledBy(env: Env, mode: Mode | null) {
  const callbackUrl = baseOf(env.CALLBACK_URL)
  const agentUrl = baseOf(env.AGENT_URL)
  const callbackSecret = listOf(env.CALLBACK_SECRET).join(",")
  const asksApi = mode === "api"
  const asksAgents = mode === "embedded" && isSet(env.AGENT_URL)
  const roomFlaw = firstOf({
    CALLBACK_URL: asksApi && !callbackUrl,
    AGENT_URL: asksAgents && !agentUrl,
    CALLBACK_SECRET: (asksApi || asksAgents) && !callbackSecret,
  })
  return { callbackUrl, agentUrl, callbackSecret, roomFlaw }
}

function read(env: Env): { config: Config; ignored: string[] } {
  const { limits, ignored } = limitsOf(env.LIMITS)
  const isOn = (
    name: "TEST_ROOMS" | "KICK_INDEX" | "DEBUG",
    usual: boolean,
  ) => {
    const said = textOf(env[name])
    if (said === "1" || said === "0") return said === "1"
    if (said) ignored.push(name)
    return usual
  }
  const mode = isSet(env.UPSTREAM) ? oneOf(MODES, env.UPSTREAM) : "embedded"
  const keys = keysIn(env.TICKET_PUBLIC_KEYS)
  const good = keys.filter(isKey)
  const locationHint = oneOf(LOCATION_HINTS, env.LOCATION_HINT)
  const jurisdiction = oneOf(JURISDICTIONS, env.JURISDICTION)
  const days = Number(textOf(env.ARCHIVE_DAYS))
  if (isSet(env.ARCHIVE_DAYS) && !isPositive(days)) ignored.push("ARCHIVE_DAYS")
  const config: Config = {
    ...{ mode, limits, release, locationHint, jurisdiction },
    ...calledBy(env, mode),
    doorAt: doorOf(env),
    publicUrl: urlOf(env.PUBLIC_URL)?.origin ?? null,
    hasTestRooms: isOn("TEST_ROOMS", true),
    hasKickIndex: isOn("KICK_INDEX", mode !== "api"),
    debug: isOn("DEBUG", false),
    retentionMs: isPositive(days) ? days * DAY_MS : null,
    version: textOf(env.VERSION) || textOf(env.CF_VERSION?.tag) || release,
    ticketKeys: JSON.stringify({ keys: good }),
    kids: good.map(({ kid }) => kid),
    internalSecret: listOf(env.INTERNAL_SECRET).join(","),
    flaw: firstOf({
      // This one first: if it is invalid, not even a kick knows where the rooms are.
      JURISDICTION: isSet(env.JURISDICTION) && !jurisdiction,
      PUBLIC_URL: isSet(env.PUBLIC_URL) && !urlOf(env.PUBLIC_URL),
      TICKET_PUBLIC_KEYS: !keys.length || !keys.every(isKey),
      UPSTREAM: !mode,
      LOCATION_HINT: isSet(env.LOCATION_HINT) && !locationHint,
    }),
  }
  return { config, ignored }
}

const known = new WeakMap<Env, Config>()

/** The config of these bindings. An invalid value never throws: `flaw` names it. */
export function configOf(env: Env): Config {
  const found = known.get(env)
  if (found) return found
  const { config, ignored } = read(env)
  known.set(env, config)
  if (ignored.length) {
    const { version } = config
    const line = { ev: "settings-ignored", version, names: ignored }
    console.warn(JSON.stringify(line))
  }
  return config
}
