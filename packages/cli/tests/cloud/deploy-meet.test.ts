import { readdirSync } from "node:fs"
import { describe, expect, onTestFinished, test, vi } from "vitest"
import { ciEnvOf, newSaved } from "../../src/cloud/keys.ts"
import { type Saved, save } from "../../src/cloud/saved.ts"
import { withNew, without } from "../../src/cloud/swap.ts"
import { until } from "../tab.ts"
import { terminal, watchTerminal } from "./cloudflare.ts"
import { type Act, askIn, callIn, installWrangler } from "./fake-wrangler.ts"
import { savedOf } from "./keys-folder.ts"
import {
  DOMAIN,
  expectStopped,
  HOME,
  healthz,
  least,
  nobody,
  project,
} from "./project.ts"

const { net, knows, ...fakes } = await vi.hoisted(() => import("./net.ts"))
vi.mock("../../src/cloud/catch-up.ts", fakes.catchUp)
vi.mock("../../src/cloud/smoke/steady.ts", fakes.steady)
vi.mock("../../src/cloud/smoke.ts", fakes.smoke)

watchTerminal()

const config = { ...least, url: DOMAIN }
const MINUTE = 60_000

/** A folder whose key was already live, with anything else to say about it. */
function landedIn(root: string, more: Partial<Saved> = {}): Saved {
  const saved = savedOf(root)
  const [{ jwk }] = saved.keys
  const next = {
    ...saved,
    keys: [{ jwk, landed: 1 }] as Saved["keys"],
    ...more,
  }
  save(root, next)
  return next
}

const kidOf = ({ keys: [{ jwk }] }: Saved) => `${jwk.kid}`

/** Stops before the deploy. With --dry-run it only warns, and with --immediate it deploys. */
async function expectRefused(
  setup: Parameters<typeof project>[0],
  why: RegExp,
  arrange: (root: string) => void = () => {},
) {
  const target = await project(setup)
  arrange(target.root)
  await expectStopped(target, why)
  expect(await target.deploy({ "dry-run": true })).toBe(0)
  expect(terminal.out).toMatch(why)
  expect(callIn(target.root)?.args).toContain("--dry-run")
  expect(await target.deploy({ immediate: true })).toBe(0)
  return target
}

describe("when the live relay has other keys", () => {
  test("a new computer does not cut off the people inside", async () => {
    await expectRefused(
      { config },
      /does not know the secret of this folder.*cloud\.json from there.*<new>,<old>/,
      () => {
        net.known = { is: "stranger" }
      },
    )
  })

  test("nor does a folder from before the secret changed", async () => {
    await expectRefused({ config }, /does not know the secret/, (root) => {
      landedIn(root)
      net.known = { is: "stranger" }
    })
  })

  test("nor does a copy from before a key swap remove the key that the app already uses", async () => {
    await expectRefused(
      { config },
      /accepts the key fresh-key, which is not in this folder.*old copy/,
      (root) => {
        net.known = knows(kidOf(landedIn(root)), "fresh-key", "smoke")
      },
    )
  })

  test("a key dropped here is dropped there without a question", async () => {
    const { root, deploy } = await project({ config })
    const old = landedIn(root)
    const both = await withNew(old)
    const [, fresh] = both.keys
    save(root, without(both, kidOf(old), { force: true }))
    net.known = knows(kidOf(old), `${fresh?.jwk.kid}`, "smoke")
    expect(await deploy()).toBe(0)
  })

  test("during a swap, it is enough that it knows the old one", async () => {
    const { root, deploy } = await project({ config })
    const old = landedIn(root)
    save(root, await withNew(old))
    net.known = knows(kidOf(old), "smoke")
    expect(await deploy()).toBe(0)
  })

  test("keys from the environment are not questioned", async () => {
    const env = ciEnvOf(await newSaved(), config)
    const { root, deploy } = await project({ config, env, bare: true })
    net.known = { is: "stranger" }
    expect(await deploy()).toBe(0)
    expect(askIn(root)).toBeNull()
  })
})

describe("without knowing which keys it accepts", () => {
  const why =
    /could not check which keys.* at https:\/\/relay\.acme\.com accepts: it did not say/

  const silent = () => {
    net.known = { is: "unknown", why: "it did not say" }
  }

  test("a folder that never deployed stops, and says why", async () => {
    await expectRefused({ config }, why, silent)
  })

  test("one that has deployed goes on, with a warning", async () => {
    const { root, deploy } = await project({ config })
    landedIn(root)
    silent()
    expect(await deploy()).toBe(0)
    expect(terminal.out).toMatch(why)
    expect(askIn(root)).toBeNull()
  })
})

describe("with no relay at the URL, or with no URL", () => {
  test("the first deploy asks Cloudflare whether the Worker exists, and goes on", async () => {
    const { root, deploy, scratch } = await project()
    expect(await deploy()).toBe(0)
    const { args = [], secrets, env, config } = askIn(root) ?? {}
    expect(args.slice(0, 5)).toEqual([
      ...["deployments", "list", "--name", "acme-relay", "--json"],
    ])
    expect(config?.name).toBe("acme-relay")
    expect(secrets).toBeNull()
    expect(env?.CLOUDFLARE_ENV).toBe("")
    expect(terminal.out + terminal.err).not.toContain("what wrangler says")
    expect(readdirSync(scratch)).toEqual([])
  })

  test("so does one with the url in the config", async () => {
    const { root, deploy } = await project({ config, answer: nobody })
    await expect(deploy()).rejects.toThrow(/deployed, and .* in time/)
    expect(askIn(root)).not.toBeNull()
  })

  test("a Worker that already exists is not replaced blindly", async () => {
    const act = { targets: [HOME], found: true as const }
    await expectRefused(
      { act },
      /already has a Worker named acme-relay.*not a relay, choose another `name`.*--immediate would replace it.*put its `url`.*cloud\.json from there.*--immediate/,
    )
  })

  test("with a url where there is none, the message does not ask for another", async () => {
    const act = { targets: [HOME], found: true as const }
    const target = await project({ act, config, answer: nobody })
    await expectStopped(
      target,
      /already has a Worker.*choose another `name`.*relay\.acme\.com did not answer: getaddrinfo ENOTFOUND\. Check the `url`/,
    )
  })

  test.for<[code: number | null, message: string, way: RegExp]>([
    [10000, "Authentication error", /npx wrangler login/],
    [null, "More than one account available", /CLOUDFLARE_ACCOUNT_ID/],
    [10013, "An unknown error has occurred", /right above/],
  ])(
    "without an answer from Cloudflare, it stops: %s %s",
    async ([code, message, way]) => {
      const found = { code, message }
      await expectRefused({ act: { targets: [HOME], found } }, way)
      const isSaid = terminal.err.includes("what wrangler says")
      expect(isSaid).toBe(code === 10013)
    },
  )

  test("a Ctrl+C during the question stops everything, and nothing is deployed", async () => {
    const { root, deploy } = await project({ act: { found: "hangs" } })
    const exit = deploy()
    await until(() => askIn(root) !== null, "the question arrives", 10_000)
    process.emit("SIGINT")
    expect(await exit).toBe(130)
    expect(terminal.out).toContain("nothing was deployed")
    expect(callIn(root)).toBeNull()
  })
})

describe("the next deploy of the same folder", () => {
  test.for<[what: string, act: Act]>([
    [
      "the network went down",
      { failure: { code: null, message: "fetch failed" } },
    ],
    ["a Ctrl+C came", { hangs: true }],
  ])("goes on if, during the upload, %s", async ([, act]) => {
    const { root, deploy } = await project({ act, answer: nobody })
    const first = deploy().catch(() => 1)
    if (act.hangs) {
      await until(() => callIn(root) !== null, "the upload starts", 10_000)
      process.emit("SIGINT")
    }
    expect(await first).not.toBe(0)
    // The version arrived before the cut.
    installWrangler(root, { targets: [HOME], found: true })
    net.ask = () => healthz(`${callIn(root)?.args.at(-1)}`)
    expect(await deploy()).toBe(0)
    expect(terminal.out).toContain("The relay is live")
  })

  test("stops if nothing was deployed, because someone answered no to wrangler", async () => {
    const { root, deploy } = await project({ act: { isDeclined: true } })
    await expect(deploy()).rejects.toThrow(/nothing was deployed/)
    installWrangler(root, { targets: [HOME], found: true })
    await expect(deploy()).rejects.toThrow(/already has a Worker/)
  })

  test("stops again, with an old copy, if the relay no longer answers", async () => {
    const target = await project({ config })
    const { root, deploy } = target
    const [{ jwk }] = savedOf(root).keys
    landedIn(root, { url: DOMAIN, keys: [{ jwk, sent: 1, landed: 1 }] })
    net.known = knows("fresh-key", "smoke")
    await expect(deploy()).rejects.toThrow(/old copy/)
    net.ask = nobody
    installWrangler(root, { targets: [HOME], found: true })
    await expectStopped(target, /already has a Worker/)
  })

  test("goes on if the URL of the first one does not answer yet", async () => {
    const act = { targets: [HOME] }
    const { root, deploy } = await project({ act, answer: nobody })
    await expect(deploy()).rejects.toThrow(/did not answer with it in time/)
    expect(savedOf(root).keys[0]).not.toHaveProperty("landed")
    net.ask = () => healthz(`${callIn(root)?.args.at(-1)}`)
    net.known = knows(kidOf(savedOf(root)), "smoke")
    expect(await deploy()).toBe(0)
    expect(net.asked).toEqual([HOME])
  })

  test("goes on if it never answered", async () => {
    const { root, deploy } = await project({ answer: nobody })
    await deploy().catch(() => {})
    await expect(deploy()).rejects.toThrow(/did not answer with it in time/)
    expect(terminal.out).toContain("Warning  could not check")
    expect(savedOf(root).url).toBe(HOME)
  })

  test("that changes the domain asks where the relay is", async () => {
    const { root, deploy } = await project({ config })
    const saved = landedIn(root, { url: HOME })
    net.known = knows(kidOf(saved), "smoke")
    expect(await deploy()).toBe(0)
    expect(net.asked).toEqual([HOME])
    expect(savedOf(root).url).toBe(DOMAIN)
  })

  test("after a rollback, starts the waits of the swap over", async () => {
    const now = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ["Date"], now })
    onTestFinished(() => void vi.useRealTimers())
    const { root, deploy } = await project({ config })
    const old = landedIn(root)
    const {
      keys: [, fresh],
      ...both
    } = await withNew(old)
    if (!fresh) throw new Error("the new key is missing")
    const first = { ...fresh, landed: now - 11 * MINUTE }
    save(root, { ...both, keys: [old.keys[0], first] })
    // The rollback removed it from there.
    net.known = knows(kidOf(old), "smoke")
    expect(await deploy()).toBe(0)
    expect(savedOf(root).keys[1]?.landed).toBe(now)
    expect(terminal.out).toContain("step 1 of 3: the new one is deployed")
  })
})
