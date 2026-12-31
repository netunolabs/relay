import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test, vi } from "vitest"
import { runDeploy } from "../../src/cloud/deploy.ts"
import { addressIn, savedIn } from "../../src/cloud/saved.ts"
import type { Answer } from "../../src/cloud/smoke/steady.ts"
import type { RelayConfig } from "../../src/config.ts"
import { until } from "../tab.ts"
import { temporary } from "../temporary.ts"
import { terminal, watchTerminal } from "./cloudflare.ts"
import { callIn } from "./fake-wrangler.ts"
import {
  DOMAIN,
  expectStopped,
  HOME,
  healthz,
  least,
  nobody,
  project,
} from "./project.ts"

const { net, ...fakes } = await vi.hoisted(() => import("./net.ts"))
vi.mock("../../src/cloud/catch-up.ts", fakes.catchUp)
vi.mock("../../src/cloud/smoke/steady.ts", fakes.steady)
vi.mock("../../src/cloud/smoke.ts", fakes.smoke)

watchTerminal()

describe("what is deployed", () => {
  test("the code, the secrets and the version go in one call", async () => {
    const { root, deploy } = await project()
    expect(await deploy()).toBe(0)
    const call = callIn(root)
    expect(call?.args).toEqual([
      ...["deploy", "--config", expect.any(String)],
      ...["--secrets-file", expect.any(String)],
      ...["--tag", expect.stringMatching(/^\d+\.\d+\.\d+-[a-z\d]+$/)],
    ])
    expect(call?.config).toMatchObject({
      name: "acme-relay",
      workers_dev: true,
    })
    expect(call?.config.vars).toEqual({})
  })

  test("only your account on this computer can read the file of the secrets, and it is deleted at the end", async () => {
    const { root, deploy, scratch } = await project()
    await deploy()
    const { files = [], secrets } = callIn(root) ?? {}
    expect(files).toHaveLength(2)
    for (const { path, mode } of files) {
      expect(path.startsWith(scratch)).toBe(true)
      expect(mode).toBe(0o600)
    }
    expect(readdirSync(scratch)).toEqual([])
    const saved = savedIn(root)
    expect(Object.keys(secrets ?? {}).sort()).toEqual([
      ...["INTERNAL_SECRET", "TICKET_PUBLIC_KEYS"],
    ])
    expect(secrets?.INTERNAL_SECRET).toBe(saved?.secret)
    expect(secrets?.TICKET_PUBLIC_KEYS).toContain(`${saved?.keys[0].jwk.x}`)
    expect(secrets?.TICKET_PUBLIC_KEYS).not.toContain('"d"')
  })

  test("with an agent to call, the callback secret goes too", async () => {
    const agentUrl = "https://agents.acme.com/relay"
    const { root, deploy } = await project({ config: { ...least, agentUrl } })
    await deploy()
    expect(callIn(root)?.secrets).toHaveProperty("CALLBACK_SECRET")
  })

  test("no secret goes through the arguments or the terminal", async () => {
    const { root, deploy } = await project()
    await deploy()
    await deploy({ "dry-run": true })
    const saved = savedIn(root)
    const seen =
      JSON.stringify(callIn(root)?.args) + terminal.out + terminal.err
    for (const secret of [
      ...[saved?.secret, saved?.callbackSecret],
      ...[saved?.smoke.d, saved?.keys[0].jwk.d],
    ])
      expect(seen).not.toContain(secret)
  })

  test("the options become those of wrangler", async () => {
    const { root, deploy } = await project()
    await deploy({ immediate: true, tag: "v7" })
    const { args = [] } = callIn(root) ?? {}
    expect(args.slice(args.indexOf("--tag"))).toEqual([
      ...["--tag", "v7", "--durable-objects-code-update-mode", "immediate"],
    ])
  })

  test("it runs in the folder of the project, without a wrangler environment", async () => {
    const env = { CLOUDFLARE_ENV: "production", CLOUDFLARE_API_TOKEN: "t" }
    const { root, deploy } = await project({ env })
    await deploy()
    const { cwd = "", env: seen } = callIn(root) ?? {}
    expect(cwd.endsWith(root)).toBe(true)
    expect(seen).toEqual({ CLOUDFLARE_ENV: "", CLOUDFLARE_API_TOKEN: "t" })
  })
})

describe("what stops before wrangler", () => {
  test("without keys, says how to create them, here and in CI", async () => {
    await expectStopped(
      await project({ bare: true }),
      /relay keys[\s\S]*TICKET_PUBLIC_KEYS/,
    )
  })

  test("without a config, shows the smallest one", async () => {
    const { place } = await project()
    const root = temporary()
    await expect(runDeploy({}, { ...place, root })).rejects.toThrow(
      /there is no netuno-relay\.json.*"name"/,
    )
  })

  test("with a wrong field name in it, says which one", async () => {
    const wrong = { ...least, limit: 3 } as RelayConfig
    await expectStopped(
      await project({ config: wrong }),
      /limit: unknown field/,
    )
  })
})

describe("after the deploy", () => {
  test("waits for the URL to answer with the new version, and only then runs the smoke test", async () => {
    const { deploy, asked, smoked, place } = await project({
      answer: (tag, times) => {
        if (times === 1) throw new Error("getaddrinfo ENOTFOUND")
        if (times === 2) return { status: 404, location: "", body: "<html>" }
        return healthz(times < 4 ? "old" : tag)
      },
    })
    place.patience = 20_000
    expect(await deploy({ tag: "v2" })).toBe(0)
    expect(asked).toEqual(Array(4).fill(`${HOME}/healthz`))
    expect(smoked).toHaveLength(1)
    expect(smoked[0]).toMatchObject({ url: HOME, version: "v2", config: least })
  })

  test("a URL where nothing answers is not taken for a first deploy", async () => {
    const { deploy } = await project({
      config: { ...least, url: DOMAIN },
      answer: () => {
        // This is what Node throws for a refused connection.
        throw new AggregateError([])
      },
    })
    const said = /nothing answers there/
    await deploy({ "dry-run": true })
    expect(terminal.out).toMatch(said)
    expect(terminal.out).not.toContain("first deploy")
    await expect(deploy()).rejects.toThrow(said)
  })

  test("the folder learns where the relay is, and that the key works", async () => {
    const { root, deploy } = await project()
    await deploy()
    const saved = savedIn(root)
    expect(saved?.url).toBe(HOME)
    expect(saved?.keys[0].landed).toBeGreaterThan(0)
    expect(terminal.out).toContain(HOME)
  })

  test("with --no-smoke, still waits for the version", async () => {
    const { deploy, asked, smoked } = await project()
    expect(await deploy({ "no-smoke": true })).toBe(0)
    expect(asked).toHaveLength(1)
    expect(smoked).toEqual([])
  })

  test("a smoke test that fails says how to roll back, if there is a version to go back to", async () => {
    const { deploy } = await project()
    net.smoke = async () => false
    await expect(deploy()).rejects.toThrow(
      /the smoke test failed\. Fix it, and run `npx @netunolabs\/relay deploy` again$/,
    )
    await expect(deploy()).rejects.toThrow(
      /the smoke test failed.*npx wrangler rollback --name acme-relay/,
    )
  })

  test.for<[why: string, answer: Answer, way: RegExp]>([
    [
      ...(["a domain that nobody connected", healthz("other")] as const),
      /still runs other.*deployments list --name acme-relay`$/,
    ],
    [
      "the quota of the Free plan",
      { status: 429, location: "", body: "error code: 1027" },
      /daily request limit of the Free plan/,
    ],
    [
      "something else at the URL",
      { status: 200, location: "", body: "<html>" },
      /is not a relay.*"customDomain": true/,
    ],
  ])(
    "the time runs out with %s, and the message says so",
    async ([, answer, way]) => {
      const { root, deploy, smoked } = await project({
        ...{ config: { ...least, url: DOMAIN }, answer: () => answer },
      })
      await expect(deploy()).rejects.toThrow(way)
      expect(smoked).toEqual([])
      expect(savedIn(root)?.keys[0]).not.toHaveProperty("landed")
    },
  )

  test("a url that is not the one Cloudflare gave stops, and shows both", async () => {
    const url = "https://acme-relay.other.workers.dev"
    const { root, deploy } = await project({ config: { ...least, url } })
    await expect(deploy()).rejects.toThrow(/deployed at .*acme\.workers\.dev/)
    // Whoever removes the `url`, as the message says, still finds what was deployed.
    expect(savedIn(root)?.url).toBe(HOME)
  })

  test("the command to run after a time limit or a Ctrl+C knows the URL", async () => {
    const { root, place } = await project({ answer: nobody })
    const exit = runDeploy({}, { ...place, patience: 60_000 })
    await until(() => terminal.out.includes("Waiting"), "the wait")
    process.emit("SIGINT")
    expect(await exit).toBe(130)
    expect(terminal.out).toContain("run `npx @netunolabs/relay smoke`")
    expect(addressIn({}, root)).toBe(HOME)
    expect(savedIn(root)?.keys[0]).not.toHaveProperty("landed")
    await expect(runDeploy({}, place)).rejects.toThrow(
      `run \`npx @netunolabs/relay smoke ${HOME}\``,
    )
  })

  test("a --tag that is already live is deployed with a warning", async () => {
    const config = { ...least, url: DOMAIN }
    const { deploy } = await project({ config, answer: () => healthz("v7") })
    const warned = /Warning {2}v7 is already the live version/
    expect(await deploy({ tag: "v7" })).toBe(0)
    expect(terminal.out).toMatch(warned)
    terminal.out = ""
    await deploy({ tag: "v8" }).catch(() => {})
    expect(terminal.out).not.toMatch(warned)
  })

  test("a Ctrl+C during the smoke test exits at once, and says how to check later", async () => {
    const { root, deploy } = await project()
    net.smoke = () => {
      setImmediate(() => process.emit("SIGINT"))
      return new Promise(() => {})
    }
    expect(await deploy()).toBe(130)
    expect(terminal.out).toContain("run `npx @netunolabs/relay smoke`")
    // The version answered before that: its key works.
    expect(savedIn(root)?.keys[0].landed).toBeGreaterThan(0)
  })

  test("warns about a relay that was deployed without a variable", async () => {
    const { deploy } = await project({
      answer: (tag) => healthz(tag, { flaw: "CALLBACK_URL" }),
    })
    expect(await deploy()).toBe(0)
    expect(terminal.out).toContain("without CALLBACK_URL")
  })
})

describe("with --dry-run", () => {
  test("shows the config, the names and what would change, and deploys nothing", async () => {
    const config = { ...least, url: DOMAIN, upstream: "none" as const }
    const { root, deploy, smoked } = await project({ config })
    expect(await deploy({ "dry-run": true, tag: "v3" })).toBe(0)
    expect(callIn(root)?.args.at(-1)).toBe("--dry-run")
    expect(smoked).toEqual([])
    const { keys } = savedIn(root) ?? {}
    expect(keys?.[0]).not.toHaveProperty("landed")
    for (const said of [
      ...['"PUBLIC_URL": "https://relay.acme.com"', "INTERNAL_SECRET"],
      ...[`${keys?.[0].jwk.kid}, smoke`, "v3"],
      ...["the mode changes from embedded to none", "Nothing was deployed"],
    ])
      expect(terminal.out).toContain(said)
  })

  test("runs without any key, as in the check of a pull request", async () => {
    const { root, deploy } = await project({ bare: true })
    expect(await deploy({ "dry-run": true })).toBe(0)
    expect(callIn(root)?.args).not.toContain("--secrets-file")
    expect(existsSync(join(root, ".relay"))).toBe(false)
  })

  test("an invalid secret fails here too", async () => {
    const env = { TICKET_PUBLIC_KEYS: "{" }
    const { deploy } = await project({ env, bare: true })
    await expect(deploy({ "dry-run": true })).rejects.toThrow("not a list")
  })
})
