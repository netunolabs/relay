import { newKey } from "@netunolabs/relay-contract/keys"
import { describe, expect, test, vi } from "vitest"
import { newSaved } from "../../src/cloud/keys.ts"
import { save } from "../../src/cloud/saved.ts"
import { smokeKeysFrom } from "../../src/cloud/smoke/keys.ts"
import { askFresh } from "../../src/cloud/smoke/steady.ts"
import { smoke } from "../../src/commands/smoke.ts"
import { hurried, standIn, terminal, watchTerminal } from "./cloudflare.ts"

vi.mock(import("../../src/cloud/smoke/steady.ts"), async (original) => ({
  ...(await original()),
  askFresh: vi.fn(),
}))

watchTerminal()

const { privateJwk, publicJwk } = await newKey("smoke-1", ["test"])
const KEY = JSON.stringify(privateJwk)
const SECRET = "s".repeat(43)

describe("the keys of the smoke test", () => {
  test("come from the environment", () => {
    const env = { SMOKE_KEY: KEY, INTERNAL_SECRET: SECRET }
    expect(smokeKeysFrom(env)).toEqual({ key: privateJwk, secret: SECRET })
    expect(smokeKeysFrom({})).toBeNull()
  })

  test("are named one by one when missing", () => {
    expect(() => smokeKeysFrom({ SMOKE_KEY: KEY })).toThrow("INTERNAL_SECRET")
    expect(() => smokeKeysFrom({ INTERNAL_SECRET: SECRET })).toThrow(
      "SMOKE_KEY",
    )
  })

  test.for([
    ["the public key", JSON.stringify(publicJwk)],
    ["a secret", SECRET],
    ["a key without a kid", JSON.stringify({ ...privateJwk, kid: undefined })],
  ])(
    "do not take %s instead, and the refusal does not show it",
    ([, given]) => {
      const env = { SMOKE_KEY: given, INTERNAL_SECRET: SECRET }
      let said = ""
      try {
        smokeKeysFrom(env)
      } catch (e) {
        said = String(e)
      }
      expect(said).toContain("SMOKE_KEY")
      for (const secret of [given, publicJwk.x, privateJwk.d, SECRET])
        expect(said).not.toContain(secret)
    },
  )
})

describe("relay smoke", () => {
  const withKeys = () => {
    vi.stubEnv("SMOKE_KEY", KEY)
    vi.stubEnv("INTERNAL_SECRET", SECRET)
  }

  /** What there is at the URL, at the door and in the rooms. Returns the URLs asked for. */
  function finding(body: string, status = 200) {
    const asked = new Set<string>()
    vi.mocked(askFresh).mockImplementation(async (url) => {
      asked.add(new URL(url).origin)
      return { status, location: "", body }
    })
    vi.stubGlobal("fetch", async (url: string) => {
      asked.add(new URL(url).origin)
      return new Response(body, { status })
    })
    return asked
  }

  test("without a URL, checks the one in the config, and exits with 1 if it fails", async () => {
    standIn()
    withKeys()
    const asked = finding("<html>")
    expect(await hurried(() => smoke.run([]))).toBe(1)
    expect([...asked]).toEqual(["https://relay.acme.com"])
    expect(terminal.out).toContain("FAILED")
  })

  test("with nothing in the environment, uses the keys and the URL that the deploy left in the folder", async () => {
    const root = standIn({ url: undefined })
    save(root, { ...(await newSaved()), url: "https://acme.x.workers.dev" })
    const asked = finding("<html>")
    expect(await hurried(() => smoke.run([]))).toBe(1)
    expect([...asked]).toEqual(["https://acme.x.workers.dev"])
  })

  test("says that a new URL on workers.dev does not exist yet", async () => {
    withKeys()
    const url = "https://acme.x.workers.dev"
    finding("<html>", 404)
    expect(await hurried(() => smoke.run([url]))).toBe(1)
    expect(terminal.out).toMatch(/is not a relay \(404\)\. .*up to 2 minutes/)
    expect(await hurried(() => smoke.run(["https://relay.acme.com"]))).toBe(1)
    expect(terminal.out.match(/2 minutes/g)).toHaveLength(1)
  })

  test.for<[what: string, args: string[], exit: number]>([
    ["the relay of the folder", [], 1],
    ["the relay of the folder, by its URL", ["https://relay.acme.com"], 1],
    ["another one, unknown to the folder", ["https://relay.other.com"], 0],
  ])("with the test rooms closed: %s", async ([, args, exit]) => {
    standIn()
    withKeys()
    const health = { version: "v1", release: "0.1.0", mode: "none" }
    vi.mocked(askFresh).mockImplementation(async (url) =>
      url.startsWith("http:")
        ? { status: 403, location: "", body: "" }
        : { status: 200, location: "", body: JSON.stringify(health) },
    )
    vi.stubGlobal("fetch", async () =>
      Response.json({ code: "disabled" }, { status: 409 }),
    )
    expect(await hurried(() => smoke.run(args))).toBe(exit)
    expect(terminal.out).toMatch(
      exit ? /FAILED .*leaves them open/ : /test rooms are closed/,
    )
  })

  test("with --tag, only starts once that version is live", async () => {
    standIn()
    withKeys()
    const health = {
      ok: true,
      version: "old",
      release: "0.1.0",
      mode: "none",
    }
    finding(JSON.stringify(health))
    expect(await hurried(() => smoke.run(["--tag", "new"]))).toBe(1)
    expect(terminal.out).toMatch(/FAILED .*new/)
  })

  test("without keys, says where they are", async () => {
    standIn()
    await expect(smoke.run([])).rejects.toThrow(
      /`npx @netunolabs\/relay keys`.*SMOKE_KEY and INTERNAL_SECRET/,
    )
  })

  test.for(["relay.acme.com", "ftp://relay.acme.com", ""])(
    "refuses %j as a URL",
    async (address) => {
      withKeys()
      await expect(smoke.run([address])).rejects.toMatchObject({ exit: 2 })
    },
  )
})
