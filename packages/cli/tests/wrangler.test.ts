import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { configFrom, type RelayConfig } from "../src/config.ts"
import { WORKER, wranglerFor } from "../src/worker.ts"
import { secretsOf, wranglerOf } from "../src/wrangler.ts"

const least: RelayConfig = { name: "acme-relay", url: "https://relay.acme.com" }
const api: RelayConfig = {
  ...least,
  upstream: "api",
  callbackUrl: "https://api.acme.com/internal/relay",
}

const text = `{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "realtime", // the "name" here
  "main": "src/index.ts",
  /* what
     goes through */
  "docs": "https://a.com/*", "tail": "// nothing, }",
  "analytics_engine_datasets": [{ "binding": "METRICS", "dataset": "realtime" }],
  "ratelimits": [
    { "name": "ADMISSIONS", "namespace_id": "1", "simple": { "limit": 5, "period": 60 } },
  ],
  "exports": { "Room": { "type": "durable-object" }, "New": { "type": "x" }, },
  "vars": { "PUBLIC_URL": "http://127.0.0.1:8790", "UPSTREAM": "embedded" },
}`
const from = (config: RelayConfig) =>
  wranglerOf({ text, dir: "/repo/worker" }, configFrom(config))

describe("the wrangler config", () => {
  test("carries the name, the Worker and the URL of this relay", () => {
    expect(from(least)).toMatchObject({
      name: "acme-relay",
      main: "/repo/worker/src/index.ts",
      workers_dev: false,
      preview_urls: false,
    })
  })

  test("lets the rest of the generic config through, with comments or without", () => {
    const generated = from(least)
    expect(generated).toMatchObject({
      docs: "https://a.com/*",
      tail: "// nothing, }",
      exports: { Room: { type: "durable-object" }, New: { type: "x" } },
    })
    expect(generated).not.toHaveProperty("$schema")
  })

  test("opens workers.dev only for a relay that lives there", () => {
    const url = "https://acme-relay.acme.workers.dev"
    expect(from({ ...least, url }).workers_dev).toBe(true)
    const near = "https://acme-relay.workers.dev.acme.com"
    expect(from({ ...least, url: near }).workers_dev).toBe(false)
  })

  test("without a url, it lives on workers.dev, and its URL is the one in the request", () => {
    const { workers_dev, vars, routes } = from({ name: "acme-relay" })
    expect(workers_dev).toBe(true)
    expect(vars).toEqual({})
    expect(routes).toBeUndefined()
  })

  // With the route in the config, wrangler would take the domain from its owner without asking.
  test("connects a domain only when asked to", () => {
    expect(from(least)).not.toHaveProperty("routes")
    expect(from({ ...least, customDomain: false })).not.toHaveProperty("routes")
    const { routes, workers_dev } = from({ ...least, customDomain: true })
    expect(routes).toEqual([{ pattern: "relay.acme.com", custom_domain: true }])
    expect(workers_dev).toBe(false)
  })

  test("only has the optional bindings that were asked for", () => {
    for (const off of [{}, { metrics: false, admissions: false } as const]) {
      const { analytics_engine_datasets, ratelimits } = from({
        ...{ ...least, ...off },
      })
      expect([analytics_engine_datasets, ratelimits]).toEqual([[], []])
    }
    const on = from({
      ...{ ...least, metrics: "acme_relay" },
      admissions: { namespaceId: "1001", limit: 9 },
    })
    expect(on.analytics_engine_datasets).toEqual([
      { binding: "METRICS", dataset: "acme_relay" },
    ])
    expect(on.ratelimits).toEqual([
      {
        ...{ name: "ADMISSIONS", namespace_id: "1001" },
        simple: { limit: 9, period: 60 },
      },
    ])
  })
})

describe("the variables", () => {
  test("have nothing from `wrangler dev`, and nothing that is already the default", () => {
    const same: RelayConfig = {
      ...{ ...least, upstream: "embedded", origins: [] },
      ...{ testRooms: true, kickIndex: true, limits: { docSyncMs: 2_000 } },
    }
    const { vars } = from(same)
    expect(vars).toEqual({ PUBLIC_URL: "https://relay.acme.com" })
  })

  test("say what differs, and only the limits that change", () => {
    const { vars } = from({
      ...{ ...least, archiveDays: 30, testRooms: false, kickIndex: false },
      ...{ agentUrl: "https://a.com/relay", locationHint: "weur" },
      ...{ jurisdiction: "eu", origins: ["https://a.com", "https://b.com"] },
      limits: { docSyncMs: 5_000, conversationSyncMs: 500 },
    })
    expect(vars).toEqual({
      PUBLIC_URL: "https://relay.acme.com",
      AGENT_URL: "https://a.com/relay",
      ALLOWED_ORIGINS: "https://a.com,https://b.com",
      TEST_ROOMS: "0",
      KICK_INDEX: "0",
      ARCHIVE_DAYS: "30",
      LOCATION_HINT: "weur",
      JURISDICTION: "eu",
      LIMITS: { docSyncMs: 5_000 },
    })
  })

  test("name the kick index only when it differs from the default of the mode", () => {
    expect(from({ ...api, kickIndex: false }).vars).not.toHaveProperty(
      "KICK_INDEX",
    )
    expect(from({ ...api, kickIndex: true }).vars.KICK_INDEX).toBe("1")
  })
})

describe("the secrets", () => {
  const all = ["TICKET_PUBLIC_KEYS", "CALLBACK_SECRET", "INTERNAL_SECRET"]

  test("`api` asks for all three, even before the API exists", () => {
    expect(secretsOf(api)).toEqual({ required: all, optional: [] })
    expect(secretsOf({ ...api, callbackUrl: null }).required).toEqual(all)
    expect(from(api).secrets).toEqual({ required: all })
  })

  test("without an API, only the public key, plus the callback secret if there is an agent", () => {
    const optional = ["INTERNAL_SECRET"]
    for (const upstream of ["none", "embedded"] as const)
      expect(secretsOf({ ...least, upstream })).toEqual({
        ...{ required: ["TICKET_PUBLIC_KEYS"], optional },
      })
    expect(secretsOf({ ...least, agentUrl: "https://a.com" })).toEqual({
      ...{ required: ["TICKET_PUBLIC_KEYS", "CALLBACK_SECRET"], optional },
    })
  })
})

describe("the Worker of this repository", () => {
  test("is deployed with the classes that the generic config declares", () => {
    const generated = wranglerFor(least)
    const { exports, durable_objects: objects } = generated as unknown as {
      exports: Record<string, unknown>
      durable_objects: { bindings: { name: string; class_name: string }[] }
    }
    const generic = readFileSync(join(WORKER, "wrangler.jsonc"), "utf8")
    expect(objects.bindings.map(({ name }) => name)).toContain("ROOM")
    for (const { class_name } of objects.bindings) {
      expect(exports).toHaveProperty(class_name)
      expect(generic).toContain(`"${class_name}"`)
    }
    expect(generated.main).toBe(join(WORKER, "src/index.ts"))
  })

  // This fails when a default or a variable name changes only in the Worker.
  test("reads from the variables what the config said", async () => {
    const { configOf } = await import(join(WORKER, "src/config.ts"))
    const x = "A".repeat(43)
    const key = { kid: "k1", kty: "OKP", crv: "Ed25519", x }
    const secrets = {
      TICKET_PUBLIC_KEYS: JSON.stringify({ keys: [key] }),
      ...{ INTERNAL_SECRET: "internal", CALLBACK_SECRET: "callback" },
    }
    const read = (config: RelayConfig) =>
      configOf({ ...wranglerFor(configFrom(config)).vars, ...secrets })

    expect(read(least)).toMatchObject({
      ...{ mode: "embedded", hasKickIndex: true, hasTestRooms: true },
      ...{ retentionMs: null, flaw: null, roomFlaw: null },
    })
    const asked = new URL("https://acme-relay.acme.workers.dev")
    const doorOf = (config: RelayConfig) => read(config).doorAt(asked)
    expect(doorOf(least).audiences).toEqual([least.url])
    expect(read({ name: "acme-relay" }).flaw).toBeNull()
    expect(doorOf({ name: "acme-relay" }).audiences).toEqual([asked.origin])
    expect(read({ ...least, upstream: "none" }).mode).toBe("none")
    expect(read(api)).toMatchObject({
      ...{ mode: "api", callbackUrl: api.callbackUrl, hasKickIndex: false },
      ...{ flaw: null, roomFlaw: null },
    })
    const waiting = read({ ...api, callbackUrl: null })
    expect(waiting).toMatchObject({ flaw: null, roomFlaw: "CALLBACK_URL" })

    const full = read({
      ...{ ...least, archiveDays: 2, testRooms: false, kickIndex: false },
      ...{ agentUrl: "https://a.com/relay", locationHint: "apac-ne" },
      ...{ jurisdiction: "fedramp", origins: ["https://app.acme.com"] },
      limits: { docSyncMs: 5_000 },
    })
    expect(full).toMatchObject({
      ...{ agentUrl: "https://a.com/relay", retentionMs: 2 * 86_400_000 },
      ...{ hasTestRooms: false, hasKickIndex: false, flaw: null },
      ...{ locationHint: "apac-ne", jurisdiction: "fedramp", roomFlaw: null },
      limits: { docSyncMs: 5_000, conversationSyncMs: 500 },
    })
    const door = full.doorAt(asked)
    expect(door.isAllowed("https://app.acme.com")).toBe(true)
    expect(door.isAllowed("https://other.acme.com")).toBe(false)
  })
})
