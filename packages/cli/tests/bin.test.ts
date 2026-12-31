import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ciEnvOf, newSaved } from "../src/cloud/keys.ts"
import { installWrangler } from "./cloud/fake-wrangler.ts"
import { Running } from "./running.ts"
import { until } from "./tab.ts"
import { temporary } from "./temporary.ts"
import { openAll, serve } from "./web.ts"

const TAG = "v7"
/** Waiting for a connection that never closes takes longer than this. */
const SOON_MS = 10_000

afterEach(() => {
  vi.unstubAllEnvs()
})

/** A relay that opens every room, even to a ticket that was tampered with, and never lets go. */
async function careless(): Promise<{ url: URL; asked: string[] }> {
  const asked: string[] = []
  const { url, server } = await serve(({ url: path = "" }, res) => {
    asked.push(path)
    res.end(JSON.stringify({ version: TAG, release: "0", mode: "none" }))
  })
  openAll(server, { t: "init" })
  return { url, asked }
}

/** The keys of a relay in the environment, as in CI. */
async function withKeys() {
  const env = ciEnvOf(await newSaved(), { name: "acme-relay" })
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
}

/** Waits for the process to exit by itself, or throws with what it said. */
async function exitOf(relay: Running): Promise<number> {
  const timer = setTimeout(() => relay.process.kill("SIGKILL"), SOON_MS)
  const code = await relay.exit
  clearTimeout(timer)
  if (code === null) throw new Error(`it did not exit: ${relay.out}`)
  return code
}

describe("the process ends with the command", { timeout: 60_000 }, () => {
  test("after the reader of a pipe has everything", async () => {
    // More than fits in a pipe, and less than Linux takes in one argument.
    const name = "x".repeat(100_000)
    const relay = new Running(temporary(), [name])
    expect(await exitOf(relay)).toBe(2)
    expect(relay.out).toContain(`unknown command "${name}"`)
    expect(relay.out).toContain("See: npx @netunolabs/relay --help")
  })

  test("in a smoke test that fails with a connection open", async () => {
    await withKeys()
    const { url } = await careless()
    const relay = new Running(temporary(), ["smoke", url.origin])
    await relay.says("FAILED")
    expect(await exitOf(relay)).toBe(1)
  })

  test("in a deploy stopped in the middle of the smoke test", async () => {
    await withKeys()
    const { url, asked } = await careless()
    const root = temporary()
    const tmp = join(root, "tmp")
    mkdirSync(tmp)
    // If a mistake ever called the real wrangler, it would not find the login of whoever runs this.
    for (const [name, value] of Object.entries({
      ...{ HOME: tmp, TMPDIR: tmp, CLOUDFLARE_API_TOKEN: "made-up" },
      NODE_OPTIONS: `--import ${join(import.meta.dirname, "without-tls.ts")}`,
    }))
      vi.stubEnv(name, value)
    const config = { name: "acme-relay", url: `https://localhost:${url.port}` }
    writeFileSync(join(root, "netuno-relay.json"), JSON.stringify(config))
    installWrangler(root)
    const relay = new Running(root, ["deploy", "--tag", TAG])
    // With https, the smoke test starts with 30 s of questions to new rooms.
    const isWalking = () => asked.some((path) => path.includes("/rooms/"))
    await until(isWalking, "the smoke test starts", 30_000)
    relay.process.kill("SIGINT")
    expect(await exitOf(relay)).toBe(130)
    expect(relay.out).toContain(
      "was not checked: run `npx @netunolabs/relay smoke`",
    )
  })
})
