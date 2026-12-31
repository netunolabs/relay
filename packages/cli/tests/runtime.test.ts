import { describe, expect, test } from "vitest"
import { runtimeOf } from "../src/local/runtime.ts"
import { settingsOf } from "../src/local/settings.ts"
import { wranglerFor } from "../src/worker.ts"

const secrets = {
  ...{ TICKET_PUBLIC_KEYS: "{}", INTERNAL_SECRET: "a", CALLBACK_SECRET: "b" },
}
const generated = wranglerFor(settingsOf({}, null).config)

describe("the Worker in Miniflare", () => {
  test("has the rooms, the variables and the secrets of a deploy", () => {
    const { env = {}, ...worker } = runtimeOf(generated, secrets, "code")
    expect(worker).toMatchObject({
      ...{ name: generated.name, exports: generated.exports },
      compatibilityDate: generated.compatibility_date,
      compatibilityFlags: generated.compatibility_flags,
    })
    for (const { name, class_name } of generated.durable_objects.bindings)
      expect(env[name]).toMatchObject({ exportName: class_name })
    for (const [name, value] of Object.entries({
      ...{ ...generated.vars, ...secrets },
    }))
      expect(env[name]).toMatchObject({ value })
  })

  test("has the metrics and the admission limit if you ask for them", () => {
    const { config } = settingsOf(
      {},
      {
        ...{ name: "acme", url: "https://relay.acme.com", metrics: "acme" },
        admissions: { namespaceId: "1", limit: 9 },
      },
    )
    const { env = {} } = runtimeOf(wranglerFor(config), secrets, "")
    expect(env.METRICS).toMatchObject({ name: "acme" })
    expect(env.ADMISSIONS).toMatchObject({
      simple: { limit: 9, period: 10 },
    })
  })

  test("a binding it cannot build is not left out in silence", () => {
    const more = { ...generated, kv_namespaces: [{ binding: "KV" }] }
    expect(() => runtimeOf(more, secrets, "")).toThrow("kv_namespaces")
  })
})
