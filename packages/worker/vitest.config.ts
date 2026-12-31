import { cloudflareTest } from "@cloudflare/vitest-plugin"
import { defineConfig } from "vitest/config"

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair
const { kty, crv, x, d } = (await crypto.subtle.exportKey(
  "jwk",
  pair.privateKey,
)) as JsonWebKey
const secret = () => crypto.randomUUID() + crypto.randomUUID()

const bindings = {
  PUBLIC_URL: "https://relay.test",
  ALLOWED_ORIGINS: "https://app.test",
  TICKET_PUBLIC_KEYS: JSON.stringify({ keys: [{ kid: "k1", kty, crv, x }] }),
  TEST_PRIVATE_KEY: JSON.stringify({ kid: "k1", kty, crv, x, d }),
  CALLBACK_SECRET: secret(),
  INTERNAL_SECRET: secret(),
  TEST_SEED: process.env.SEED ?? "",
  TEST_SEEDS: process.env.SEEDS ?? "3",
  DEBUG: "1",
  VERSION: "vitest",
  LIMITS: {
    docSyncMs: 50,
    conversationSyncMs: 50,
    frameMs: 20,
    messagesPerS: 100_000,
    bytesPerS: 10_000_000,
  },
}

/** The tests of one mode, in a Worker set up for it. */
const project = (UPSTREAM: string, include: string, more: object = {}) => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { ...bindings, UPSTREAM, ...more } },
    }),
  ],
  test: {
    name: UPSTREAM,
    include: [include],
    // On every core, a huge page misses the tests' time limit. CI has few cores, and 40% of them
    // would run one file at a time.
    maxWorkers: process.env.CI ? 2 : "40%",
    testTimeout: 60_000,
  },
})

export default defineConfig({
  test: {
    projects: [
      project("api", "tests/*.test.ts", {
        CALLBACK_URL: "https://api.test/internal/relay",
      }),
      project("embedded", "tests/embedded/*.test.ts", {
        AGENT_URL: "https://api.test/internal/relay",
      }),
      project("none", "tests/none/*.test.ts"),
    ],
    // Restarting the room on purpose rejects what was in flight, and an RPC that throws counts as
    // unhandled on the side that answers.
    onUnhandledError: (e) => !/debug (abort|fault)/.test(String(e.message)),
  },
})
