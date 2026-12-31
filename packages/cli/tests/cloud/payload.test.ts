import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { newKey } from "@netunolabs/relay-contract/keys"
import { describe, expect, test } from "vitest"
import { newSaved } from "../../src/cloud/keys.ts"
import { payloadIn, smokeKeysFor } from "../../src/cloud/payload.ts"
import type { RelayConfig } from "../../src/config.ts"
import { folderIn } from "../../src/local/folder.ts"
import { keysIn } from "../../src/local/keys.ts"
import { temporary } from "../temporary.ts"

const own: RelayConfig = { name: "acme-relay" }
const api: RelayConfig = { ...own, upstream: "api", callbackUrl: null }

const { publicJwk } = await newKey("k1")
const secret = "s".repeat(43)
const envWith = (keys: object[], callback = secret) => ({
  TICKET_PUBLIC_KEYS: JSON.stringify({ keys }),
  CALLBACK_SECRET: callback,
  INTERNAL_SECRET: secret,
})

const secretsFor = async (
  config: RelayConfig,
  env: Record<string, string | undefined>,
) => Object.keys((await payloadIn(temporary(), config, env))?.secrets ?? {})

describe("the public keys in the environment", () => {
  test.for([
    ["none", []],
    ["one without a kid", [{ ...publicJwk, kid: undefined }]],
    ["one with a kid that is not text", [{ ...publicJwk, kid: 7 }]],
    ["one with another name for Ed25519", [{ ...publicJwk, alg: "EdDSA" }]],
    ["one of another type", [{ ...publicJwk, crv: "P-256" }]],
    ["one without a kty", [{ ...publicJwk, kty: undefined }]],
    ["one cut short", [{ ...publicJwk, x: publicJwk.x?.slice(0, -3) }]],
    ["one in plain base64", [{ ...publicJwk, x: `${publicJwk.x}=` }]],
    ["one with a null `kinds`", [{ ...publicJwk, kinds: null }]],
    ["one with an empty `kinds`", [{ ...publicJwk, kinds: [] }]],
    ["one with `kind` instead of `kinds`", [{ ...publicJwk, kind: ["test"] }]],
    ["two with the same kid", [publicJwk, publicJwk]],
  ] as const)("are not deployed with %s", async ([, keys]) => {
    await expect(secretsFor(api, envWith([...keys]))).rejects.toThrow(
      "TICKET_PUBLIC_KEYS",
    )
  })
})

describe("the secrets in the environment", () => {
  test.for([
    "TICKET_PUBLIC_KEYS",
    "INTERNAL_SECRET",
    "CALLBACK_SECRET",
  ] as const)(
    "are not deployed when %s keeps the quotes of `keys show --ci`",
    async (name) => {
      const env = envWith([publicJwk])
      const quoted = { ...env, [name]: `'${env[name]}'` }
      const why = new RegExp(`${name}: came in quotes`)
      await expect(secretsFor(api, quoted)).rejects.toThrow(why)
    },
  )

  test("say the same of a SMOKE_KEY that keeps its quotes", async () => {
    const env = envWith([publicJwk])
    const payload = await payloadIn(temporary(), api, env)
    if (!payload) throw new Error("there are no secrets")
    const SMOKE_KEY = `'${JSON.stringify(publicJwk)}'`
    expect(() => smokeKeysFor(payload, { ...env, SMOKE_KEY })).toThrow(
      "SMOKE_KEY came in quotes",
    )
  })

  test.for(["INTERNAL_SECRET", "CALLBACK_SECRET"] as const)(
    "cannot have in %s one from the `relay start` of this folder",
    async (name) => {
      const root = temporary()
      const local = await keysIn(folderIn(root), "http://127.0.0.1:8790")
      const theirs = {
        ...{ INTERNAL_SECRET: local.secret },
        CALLBACK_SECRET: local.callbackSecret,
      }
      const env = { ...envWith([publicJwk]), [name]: theirs[name] }
      await expect(payloadIn(root, api, env)).rejects.toThrow("`relay start`")
    },
  )

  test("cannot have a short second value during a change either", async () => {
    const env = envWith([publicJwk], `${secret},short`)
    await expect(secretsFor(api, env)).rejects.toThrow("CALLBACK_SECRET")
  })

  test("are not asked for, or carried, when nothing checks them", async () => {
    const env = envWith([publicJwk])
    const without = { ...env, CALLBACK_SECRET: undefined }
    for (const given of [env, without])
      expect(await secretsFor(own, given)).toEqual([
        ...["TICKET_PUBLIC_KEYS", "INTERNAL_SECRET"],
      ])
    const agents = { ...own, agentUrl: "https://agents.test" }
    await expect(secretsFor(agents, without)).rejects.toThrow("CALLBACK_SECRET")
  })

  test("outside api mode, may leave out the one of the server, but not make it invalid", async () => {
    const env = { TICKET_PUBLIC_KEYS: JSON.stringify({ keys: [publicJwk] }) }
    expect(await secretsFor(own, env)).toEqual(["TICKET_PUBLIC_KEYS"])
    const short = { ...env, INTERNAL_SECRET: "short" }
    await expect(secretsFor(own, short)).rejects.toThrow("INTERNAL_SECRET")
  })
})

test("a .relay folder that is not ours stops here, before anything is deployed", async () => {
  const root = temporary()
  mkdirSync(join(root, ".relay"))
  writeFileSync(join(root, ".relay/.gitignore"), "node_modules\n")
  const saved = JSON.stringify(await newSaved())
  writeFileSync(join(root, ".relay/cloud.json"), saved)
  await expect(payloadIn(root, own, {})).rejects.toThrow(
    "the relay did not create it",
  )
})
