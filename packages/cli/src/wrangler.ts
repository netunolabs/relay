import { resolve } from "node:path"
import {
  DEFAULT_LIMITS,
  type RoomLimits,
} from "@netunolabs/relay-worker/limits"
import { isWorkersDev, type RelayConfig } from "./config.ts"

export type SecretName =
  | "TICKET_PUBLIC_KEYS"
  | "INTERNAL_SECRET"
  | "CALLBACK_SECRET"

/**
 * The fields that the generator changes, and the ones that `relay start` also builds. The rest
 * goes through from the generic config as it is.
 */
export interface WranglerConfig {
  name: string
  main: string
  compatibility_date: string
  compatibility_flags: string[]
  version_metadata: { binding: string }
  durable_objects: { bindings: { name: string; class_name: string }[] }
  exports: Record<string, { type: "durable-object"; [field: string]: unknown }>
  workers_dev: boolean
  preview_urls: boolean
  routes?: { pattern: string; custom_domain: true }[]
  secrets: { required: string[] }
  analytics_engine_datasets: { binding: string; dataset: string }[]
  ratelimits: {
    name: string
    namespace_id: string
    simple: { limit: number; period: 10 | 60 }
  }[]
  vars: Record<string, unknown>
  [field: string]: unknown
}

/** The Worker's `wrangler.jsonc`. */
export interface Generic {
  text: string
  /** Its folder: the paths start from it. */
  dir: string
}

const COMMENT = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g
const LAST_COMMA = /("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g

const parseJsonc = (text: string) =>
  JSON.parse(text.replace(COMMENT, "$1").replace(LAST_COMMA, "$1"))

/** What the deploy must send, and what this relay uses if there is one. */
export function secretsOf({ upstream, agentUrl }: Partial<RelayConfig>): {
  required: SecretName[]
  optional: SecretName[]
} {
  const required: SecretName[] = ["TICKET_PUBLIC_KEYS"]
  if (upstream === "api" || agentUrl) required.push("CALLBACK_SECRET")
  if (upstream !== "api") return { required, optional: ["INTERNAL_SECRET"] }
  // Without it, the API could not kick a person who lost access.
  return { required: [...required, "INTERNAL_SECRET"], optional: [] }
}

const flag = (value: boolean | undefined, usual: boolean) =>
  value === undefined || value === usual ? undefined : value ? "1" : "0"

function changedIn(limits: Partial<RoomLimits> = {}) {
  const changed = Object.entries(limits).filter(
    ([name, value]) => value !== DEFAULT_LIMITS[name as keyof RoomLimits],
  )
  return changed.length ? Object.fromEntries(changed) : undefined
}

/** Only what differs from the Worker's defaults. */
function varsOf(config: RelayConfig): Record<string, unknown> {
  const { upstream = "embedded", origins = [], archiveDays } = config
  const vars = {
    PUBLIC_URL: config.url && new URL(config.url).origin,
    UPSTREAM: upstream === "embedded" ? undefined : upstream,
    CALLBACK_URL: config.callbackUrl ?? undefined,
    AGENT_URL: config.agentUrl,
    ALLOWED_ORIGINS: origins.length ? origins.join(",") : undefined,
    TEST_ROOMS: flag(config.testRooms, true),
    KICK_INDEX: flag(config.kickIndex, upstream !== "api"),
    ARCHIVE_DAYS: archiveDays === undefined ? undefined : `${archiveDays}`,
    LOCATION_HINT: config.locationHint,
    JURISDICTION: config.jurisdiction,
    LIMITS: changedIn(config.limits),
  }
  return Object.fromEntries(
    Object.entries(vars).filter(([, value]) => value !== undefined),
  )
}

/** The wrangler config of a relay: the generic one, with what this checked config says. */
export function wranglerOf(
  { text, dir }: Generic,
  config: RelayConfig,
): WranglerConfig {
  const { $schema: _, ...generic }: WranglerConfig = parseJsonc(text)
  const { name, url, customDomain, metrics, admissions } = config
  const host = url && new URL(url).hostname
  const { namespaceId: namespace_id = "", ...simple } = admissions || {}
  return {
    ...generic,
    name,
    main: resolve(dir, generic.main),
    workers_dev: !host || isWorkersDev(host),
    preview_urls: false,
    // Without `routes`, wrangler leaves alone the domains that another tool connected.
    ...(host && customDomain
      ? { routes: [{ pattern: host, custom_domain: true }] }
      : {}),
    secrets: { required: secretsOf(config).required },
    analytics_engine_datasets: metrics
      ? generic.analytics_engine_datasets.map((one) => ({
          ...one,
          dataset: metrics,
        }))
      : [],
    ratelimits: admissions
      ? generic.ratelimits.map((one) => ({
          ...one,
          namespace_id,
          simple: { ...one.simple, ...simple },
        }))
      : [],
    // The generic ones are for `wrangler dev`: none of them may be deployed.
    vars: varsOf(config),
  }
}
