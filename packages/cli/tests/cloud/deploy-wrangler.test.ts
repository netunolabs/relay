import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { setTimeout } from "node:timers/promises"
import { describe, expect, onTestFinished, test, vi } from "vitest"
import { runDeploy } from "../../src/cloud/deploy.ts"
import { newSaved } from "../../src/cloud/keys.ts"
import { save, savedIn } from "../../src/cloud/saved.ts"
import { MIN_WRANGLER } from "../../src/cloud/wrangler.ts"
import { Running } from "../running.ts"
import { temporary } from "../temporary.ts"
import { terminal, watchTerminal } from "./cloudflare.ts"
import { callIn, installNpx, installWrangler } from "./fake-wrangler.ts"
import { DOMAIN, HOME, healthz, least, nobody, project } from "./project.ts"

const { net, ...fakes } = await vi.hoisted(() => import("./net.ts"))
vi.mock("../../src/cloud/catch-up.ts", fakes.catchUp)
vi.mock("../../src/cloud/smoke/steady.ts", fakes.steady)
vi.mock("../../src/cloud/smoke.ts", fakes.smoke)

watchTerminal()

describe("which wrangler runs", () => {
  /** A project without one, or with this one, and an `npx` in place of the real one. */
  async function without(version?: string, CI = "") {
    const root = temporary()
    const target = await project()
    writeFileSync(join(root, "netuno-relay.json"), JSON.stringify(least))
    save(root, await newSaved())
    if (version) installWrangler(root, {}, version)
    const bin = installNpx(root, { targets: [HOME] })
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`)
    net.ask = () => healthz("v1")
    const env = { ...process.env, CI }
    const place = { ...target.place, root, places: [root], env }
    const deploy = () => runDeploy({ tag: "v1" }, place)
    return { root, deploy, args: () => callIn(root)?.args.slice(0, 3) }
  }

  test.for([undefined, "3.114.0", "4.176.1", "5.0.0"])(
    "with %s in the project, downloads the range that works",
    async (version) => {
      const { deploy, args } = await without(version)
      expect(await deploy()).toBe(0)
      expect(args()).toEqual([
        ...["--yes", expect.stringMatching(/^wrangler@\^4\./), "deploy"],
      ])
    },
  )

  test.for<[version: string | undefined, why: RegExp]>([
    [undefined, /^there is no wrangler in this project/],
    ["3.114.0", /^the wrangler of this project is 3\.114\.0/],
  ])(
    "with %s in the project, a CI downloads nothing and says what to install",
    async ([version, why]) => {
      const { root, deploy, args } = await without(version, "true")
      await expect(deploy()).rejects.toThrow(why)
      await expect(deploy()).rejects.toThrow(/npm i -D wrangler@\^4\./)
      expect(args()).toBeUndefined()
      // Nothing was sent: the folder does not count its key as on the way to Cloudflare.
      expect(savedIn(root)?.keys[0]).not.toHaveProperty("sent")
    },
  )

  test.for(["4.176.2", "4.176.10", "4.200.0"])(
    "with %s in the project, uses it, in a CI too",
    async (version) => {
      const { root, deploy } = await project({ env: { CI: "true" } })
      installWrangler(root, { targets: [HOME] }, version)
      expect(await deploy()).toBe(0)
      expect(callIn(root)?.args[0]).toBe("deploy")
      expect(terminal.out).toContain(`wrangler ${version}`)
    },
  )

  test.for(["packages/cli", "packages/worker", "templates/cloudflare"])(
    "%s has the oldest one that a deploy accepts",
    (folder) => {
      const file = join(import.meta.dirname, "../../../..", folder)
      const text = readFileSync(join(file, "package.json"), "utf8")
      expect(JSON.parse(text).devDependencies.wrangler).toBe(MIN_WRANGLER)
    },
  )

  test("without npx, says how to install it", async () => {
    const { place } = await project()
    const env = { PATH: place.root }
    await expect(
      runDeploy({ "no-smoke": true }, { ...place, env, places: [] }),
    ).rejects.toThrow(/npm i -D wrangler/)
    expect(readdirSync(join(place.root, "tmp"))).toEqual([])
  })
})

describe("a wrangler failure says what to do", () => {
  const HALF =
    'Trigger configuration for "acme-relay" was only partially updated:'
  const domain = { ...least, url: DOMAIN, customDomain: true }
  test.for<[code: number | null, message: string, way: RegExp]>([
    [
      ...([null, "no credentials were found and the environment is"] as const),
      /npx wrangler login.*CLOUDFLARE_API_TOKEN/,
    ],
    [10000, "Authentication error", /npx wrangler login/],
    [
      null,
      "Your auth token has expired and could not be refreshed because the Cloudflare auth server could not be reached",
      /check the network/,
    ],
    [
      null,
      "More than one account available but unable to select one",
      /CLOUDFLARE_ACCOUNT_ID/,
    ],
    [
      null,
      "You need to register a workers.dev subdomain here:\nhttps://dash…",
      /workers\/onboarding/,
    ],
    // Its message carries the reason, which on its own would ask for something else.
    [
      null,
      `${HALF}\n\n  Custom domains:\n    - relay.acme.com: fetch failed`,
      /is deployed.*workers\.dev is closed.*zone of this account/,
    ],
    [10037, "You have exceeded the limit of Workers", /100 on Free: delete/],
    [10089, "You need to enable Analytics Engine", /Analytics Engine/],
    [10021, "Uncaught SyntaxError", /the reason is right above/],
  ])("%s %s", async ([code, message, way]) => {
    const act = { failure: { code, message } }
    const { root, deploy, scratch, smoked } = await project({
      ...{ act, config: domain },
    })
    await expect(deploy()).rejects.toThrow(way)
    expect(readdirSync(scratch)).toEqual([])
    expect(smoked).toEqual([])
    // Nobody knows what was deployed: the folder does not count the key as live.
    expect(savedIn(root)?.keys[0]).not.toHaveProperty("landed")
  })

  test("and does not mention a domain if none was asked for", async () => {
    const act = { failure: { code: null, message: HALF } }
    const { deploy } = await project({ act })
    await expect(deploy()).rejects.toThrow(/the reason is right above/)
  })

  test("and does not block the next deploy if only the domain failed", async () => {
    const { root, deploy } = await project({
      act: { failure: { code: null, message: HALF } },
      ...{ config: domain, answer: nobody },
    })
    await expect(deploy()).rejects.toThrow(/the domain did not connect/)
    // The Worker is there, deployed by this folder. The domain only answers after the deploy.
    installWrangler(root, { found: true })
    net.ask = () =>
      callIn(root)?.args.includes("v2") ? healthz("v2") : nobody()
    expect(await deploy({ tag: "v2" })).toBe(0)
  })
})

test("whoever answers no to wrangler reads that nothing was deployed", async () => {
  const { root, deploy, asked } = await project({ act: { isDeclined: true } })
  await expect(deploy()).rejects.toThrow(/answered no.*nothing was deployed/)
  expect(asked).toEqual([])
  expect(savedIn(root)).not.toHaveProperty("url")
  expect(await deploy({ "dry-run": true })).toBe(0)
})

describe("a Ctrl+C", () => {
  test.for(["SIGINT", "SIGTERM", "SIGQUIT"] as const)(
    "in the middle of the upload, as %s, stops everything and deletes the secrets",
    { timeout: 30_000 },
    async (signal) => {
      const { root, scratch } = await project({ act: { hangs: true } })
      const running = new Running(root, ["deploy"])
      onTestFinished(() => void running.process.kill("SIGKILL"))
      await running.says("uploading")
      expect(readdirSync(scratch)).toHaveLength(1)
      running.process.kill(signal)
      expect(await running.exit).toBe(130)
      expect(readdirSync(scratch)).toEqual([])
      expect(running.out).toContain("Run it again")
    },
  )

  test("pressed again exits at once, and the secrets are deleted all the same", async () => {
    const act = { hangs: true, isDeaf: true }
    const { root, scratch } = await project({ act })
    const running = new Running(root, ["deploy"])
    onTestFinished(() => void running.process.kill("SIGKILL"))
    await running.says("uploading")
    running.process.kill("SIGINT")
    await running.says("heard")
    // Longer than the gap that tells two presses from one that arrived twice.
    await setTimeout(400)
    expect(readdirSync(scratch)).toHaveLength(1)
    running.process.kill("SIGINT")
    expect(await running.exit).toBe(130)
    expect(readdirSync(scratch)).toEqual([])
  })
})
