import { existsSync } from "node:fs"
import { join } from "node:path"
import { newKey } from "@netunolabs/relay-contract/keys"
import { describe, expect, test, vi } from "vitest"
import { ciEnvOf, newSaved } from "../../src/cloud/keys.ts"
import { save, savedIn } from "../../src/cloud/saved.ts"
import type { RelayConfig } from "../../src/config.ts"
import { keysIn } from "../../src/local/keys.ts"
import { watchTerminal } from "./cloudflare.ts"
import { callIn } from "./fake-wrangler.ts"
import { expectStopped, least, project } from "./project.ts"

const fakes = await vi.hoisted(() => import("./net.ts"))
vi.mock("../../src/cloud/catch-up.ts", fakes.catchUp)
vi.mock("../../src/cloud/smoke/steady.ts", fakes.steady)
vi.mock("../../src/cloud/smoke.ts", fakes.smoke)

watchTerminal()

describe("the secrets in the environment, as in CI", () => {
  test("work on their own, without the file of this folder", async () => {
    const env = ciEnvOf(await newSaved(), least)
    const { root, deploy, smoked } = await project({ env, bare: true })
    expect(await deploy()).toBe(0)
    const { SMOKE_KEY = "", ...secrets } = env
    expect(callIn(root)?.secrets).toEqual(secrets)
    expect(smoked[0]).toMatchObject({
      ...{ key: JSON.parse(SMOKE_KEY), secret: secrets.INTERNAL_SECRET },
    })
    expect(existsSync(join(root, ".relay"))).toBe(false)
  })

  test("do not mix with the ones of the folder", async () => {
    const { TICKET_PUBLIC_KEYS: _, ...env } = ciEnvOf(await newSaved(), least)
    const target = await project({ env })
    await expectStopped(
      target,
      /TICKET_PUBLIC_KEYS: missing[\s\S]*cloud\.json is not read/,
    )
  })

  const api: RelayConfig = { ...least, upstream: "api", callbackUrl: null }
  test.for<[name: string, value: string, why: RegExp]>([
    ["TICKET_PUBLIC_KEYS", "{", /TICKET_PUBLIC_KEYS: not a list/],
    ["TICKET_PUBLIC_KEYS", '{"keys":[]}', /TICKET_PUBLIC_KEYS: not a list/],
    [
      "TICKET_PUBLIC_KEYS",
      '{"keys":[{}]}',
      /TICKET_PUBLIC_KEYS: a key without a kid/,
    ],
    ["INTERNAL_SECRET", "short", /INTERNAL_SECRET: has fewer than 32/],
    [
      "INTERNAL_SECRET",
      `${"a".repeat(40)},short`,
      /INTERNAL_SECRET: has fewer/,
    ],
    ["CALLBACK_SECRET", "", /CALLBACK_SECRET: missing/],
  ])("stop here by name when %s is invalid", async ([name, value, why]) => {
    const env = { ...ciEnvOf(await newSaved(), api), [name]: value }
    await expectStopped(await project({ env, bare: true, config: api }), why)
  })

  test("with a private key in the public list, are not deployed, and the key is not shown", async () => {
    const saved = await newSaved()
    const [{ jwk }] = saved.keys
    const list = JSON.stringify({ keys: [jwk] })
    const env = { ...ciEnvOf(saved, least), TICKET_PUBLIC_KEYS: list }
    const target = await project({ env, bare: true })
    const failed = await target.deploy().catch((e: Error) => e.message)
    expect(failed).toContain("the private part")
    expect(failed).not.toContain(jwk.d)
    expect(callIn(target.root)).toBeNull()
  })

  test("carry both values while a secret changes", async () => {
    const env = ciEnvOf(await newSaved(), least)
    env.INTERNAL_SECRET = `${"n".repeat(43)},${env.INTERNAL_SECRET}`
    const { root, deploy } = await project({ env, bare: true })
    expect(await deploy()).toBe(0)
    expect(callIn(root)?.secrets?.INTERNAL_SECRET).toBe(env.INTERNAL_SECRET)
  })

  test("without the key of the smoke test, stop before the deploy", async () => {
    const { SMOKE_KEY: _, ...env } = ciEnvOf(await newSaved(), least)
    await expectStopped(await project({ env, bare: true }), /SMOKE_KEY/)
    const { deploy } = await project({ env, bare: true })
    expect(await deploy({ "no-smoke": true })).toBe(0)
  })

  test("need the key of the smoke test to be among the public keys", async () => {
    const { privateJwk } = await newKey("smoke")
    const env = {
      ...ciEnvOf(await newSaved(), least),
      SMOKE_KEY: JSON.stringify(privateJwk),
    }
    await expectStopped(
      await project({ env, bare: true }),
      /the relay would refuse it/,
    )
  })
})

describe("the keys of `relay start` do not go to the cloud", () => {
  test("not through the environment, under their own name", async () => {
    const { publicJwk } = await newKey("local")
    const env = {
      TICKET_PUBLIC_KEYS: JSON.stringify({ keys: [publicJwk] }),
      INTERNAL_SECRET: "s".repeat(43),
    }
    await expectStopped(
      await project({ env, bare: true }),
      /are the ones of `relay start`/,
    )
  })

  test.for(["key", "secret"])("nor under another name: %s", async (what) => {
    const target = await project()
    const { root } = target
    const local = await keysIn(join(root, ".relay"), "http://127.0.0.1:8790")
    const saved = savedIn(root)
    if (!saved) throw new Error("the folder has no keys")
    const jwk = { ...local.key, kid: "other" }
    save(root, {
      ...saved,
      ...(what === "key" ? { keys: [{ jwk }] } : { secret: local.secret }),
    })
    await expectStopped(target, /are the ones of `relay start`/)
  })
})
