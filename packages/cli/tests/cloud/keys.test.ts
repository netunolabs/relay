import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { parseEnv } from "node:util"
import { flawOf } from "@netunolabs/relay-contract/keys"
import type { TicketKey } from "@netunolabs/relay-contract/ticket"
import { describe, expect, onTestFinished, test } from "vitest"
import { save } from "../../src/cloud/saved.ts"
import { openFolder } from "../../src/local/folder.ts"
import { keysIn, savedKeys } from "../../src/local/keys.ts"
import { WORKER } from "../../src/worker.ts"
import { watchTerminal } from "./cloudflare.ts"
import {
  expectNoSecret,
  fileOf,
  folder,
  relay,
  savedOf,
  textOf,
} from "./keys-folder.ts"

watchTerminal()

const AGENT = "https://agents.acme.com/relay"

const publicOf = (list: string): TicketKey[] => JSON.parse(list).keys

describe("relay keys, the first time", () => {
  test("keeps the keys for this account only, and outside git", async () => {
    const root = folder()
    expect((await relay("keys")).code).toBe(0)
    expect(statSync(fileOf(root)).mode & 0o777).toBe(0o600)
    expect(statSync(join(root, ".relay")).mode & 0o777).toBe(0o700)
    expect(readFileSync(join(root, ".relay/.gitignore"), "utf8")).toMatch(
      /^\*$/m,
    )
    expect(readdirSync(join(root, ".relay")).sort()).toEqual([
      ".gitignore",
      "cloud.json",
    ])
  })

  test("prints what goes on your app's server, and nothing it does not use", async () => {
    const root = folder()
    const { out } = await relay("keys")
    const { keys, secret, callbackSecret, smoke } = savedOf(root)
    const env = parseEnv(out)
    expect(JSON.parse(env.RELAY_TICKET_KEY ?? "")).toEqual(keys[0].jwk)
    expect(env.RELAY_INTERNAL_SECRET).toBe(secret)
    expect(out).not.toContain(callbackSecret)
    expect(out).not.toContain(`${smoke.d}`)
    expect(out).toContain("relay deploy")
  })

  test("prints the list that the deploy button asks for, and the Worker takes it as it is", async () => {
    folder()
    const { out } = await relay("keys")
    const line = out.split("\n").find((one) => one.startsWith('  {"keys"'))
    const list = line?.trim() ?? ""
    const { configOf } = await import(join(WORKER, "src/config.ts"))
    expect(configOf({ TICKET_PUBLIC_KEYS: list }).flaw).toBeNull()
    const [app, smoke, ...others] = publicOf(list)
    expect(others).toEqual([])
    expect(app).not.toHaveProperty("kinds")
    expect(smoke?.kinds).toEqual(["test"])
    for (const key of publicOf(list)) expect(await flawOf(key)).toBeNull()
  })

  test.for<[config: object, isUsed: boolean]>([
    [{}, false],
    [{ agentUrl: AGENT }, true],
    [{ upstream: "api", callbackUrl: null }, true],
    [{ upstream: "none" }, false],
  ])("with %j, shows the callback secret: %s", async ([config, isUsed]) => {
    folder(config)
    const { out } = await relay("keys")
    expect("RELAY_CALLBACK_SECRET" in parseEnv(out)).toBe(isUsed)
  })

  test("leaves a .relay folder that is not ours as it is", async () => {
    const root = folder()
    mkdirSync(join(root, ".relay"))
    writeFileSync(join(root, ".relay/theirs.txt"), "theirs")
    const { code, err } = await relay("keys")
    expect(code).toBe(1)
    expect(err).toContain("the relay did not create it")
    expect(readdirSync(join(root, ".relay"))).toEqual(["theirs.txt"])
  })

  test("accepts a cloud.json brought from a password manager, and git does not see it", async () => {
    const from = folder()
    await relay("keys")
    const text = textOf(from)
    const root = folder()
    mkdirSync(join(root, ".relay"))
    writeFileSync(fileOf(root), text)
    expect(savedOf(root)).toEqual(JSON.parse(text))
    const ignore = readFileSync(join(root, ".relay/.gitignore"), "utf8")
    expect(ignore).toMatch(/^\*$/m)
    for (const args of [["show"], ["add"]])
      expect((await relay("keys", ...args)).code).toBe(0)
  })

  test("answers in one line for a folder it cannot write to", async () => {
    const root = folder()
    chmodSync(root, 0o500)
    onTestFinished(() => chmodSync(root, 0o700))
    const { code, err } = await relay("keys")
    expect(code).toBe(1)
    expect(err).toMatch(/^relay: cannot write to .+\n$/)
  })

  test("shares the folder with start, each with its own keys", async () => {
    const root = folder()
    const opened = openFolder(root)
    onTestFinished(() => opened.close())
    const local = await keysIn(opened.path, "http://127.0.0.1:8790")
    expect((await relay("keys")).code).toBe(0)
    expect(savedKeys(root)).toEqual(local)
    const { keys, secret } = savedOf(root)
    expect(keys[0].jwk.kid).not.toBe(local.key.kid)
    expect(keys[0].jwk.x).not.toBe(local.key.x)
    expect(secret).not.toBe(local.secret)
  })
})

describe("relay keys, run again", () => {
  test("changes nothing, and shows no secret", async () => {
    const root = folder()
    await relay("keys")
    const before = textOf(root)
    const { code, out, err } = await relay("keys")
    expect(code).toBe(0)
    expect(textOf(root)).toBe(before)
    expect(out).toContain("Nothing changed")
    expectNoSecret(root, out + err)
  })

  test.for(["", "{}", '{"keys":[],"dropped":[]}', "not json"])(
    "does not replace a damaged file: %j",
    async (text) => {
      const root = folder()
      await relay("keys")
      writeFileSync(fileOf(root), text)
      for (const args of [["keys"], ["keys", "add"], ["keys", "show"]]) {
        const { code, err } = await relay(...args)
        expect(code).toBe(1)
        expect(err).toContain("cannot read the keys")
      }
      expect(textOf(root)).toBe(text)
    },
  )

  test.for([
    { url: "relay.acme.com" },
    { landed: "yesterday" },
    { shown: null },
  ])("nor one that someone changed by hand: %j", async ({ url, ...times }) => {
    const root = folder()
    await relay("keys")
    const saved = savedOf(root)
    const keys = saved.keys.map((key) => ({ ...key, ...times }))
    writeFileSync(fileOf(root), JSON.stringify({ ...saved, keys, url }))
    const { code, err } = await relay("keys")
    expect(code).toBe(1)
    expect(err).toContain("cannot read the keys")
  })

  test("a leftover from a cut does not leave the keys open to others", async () => {
    const root = folder()
    await relay("keys")
    writeFileSync(`${fileOf(root)}.next`, "", { mode: 0o644 })
    await relay("keys", "add")
    expect(statSync(fileOf(root)).mode & 0o777).toBe(0o600)
  })

  test("closes again a file that someone opened to others", async () => {
    const root = folder()
    await relay("keys")
    chmodSync(fileOf(root), 0o644)
    await relay("keys", "add")
    expect(statSync(fileOf(root)).mode & 0o777).toBe(0o600)
    expect(existsSync(`${fileOf(root)}.next`)).toBe(false)
  })
})

describe("relay keys show", () => {
  test("without keys, says what to run first", async () => {
    const root = folder()
    for (const args of [["show"], ["add"], ["drop", "k1"]]) {
      const { code, out, err } = await relay("keys", ...args)
      expect([code, out]).toEqual([2, ""])
      expect(err).toContain("run `npx @netunolabs/relay keys` first")
    }
    expect(existsSync(join(root, ".relay"))).toBe(false)
  })

  test("sends to stdout only what goes in a .env", async () => {
    const root = folder()
    await relay("keys")
    const { out, err } = await relay("keys", "show")
    const lines = out.trimEnd().split("\n")
    expect(lines.every((line) => /^RELAY_\w+='.*'$/.test(line))).toBe(true)
    expect(Object.keys(parseEnv(out)).sort()).toEqual([
      ...["RELAY_INTERNAL_SECRET", "RELAY_TICKET_KEY"],
    ])
    expect(err).toContain("RELAY_URL")
    expectNoSecret(root, err)
  })

  test("adds the URL, once a deploy has seen it", async () => {
    const root = folder()
    await relay("keys")
    // Nothing answers there: the question to the relay gets no answer, and the command goes on.
    save(root, { ...savedOf(root), url: "http://127.0.0.1:9" })
    const { out } = await relay("keys", "show")
    expect(parseEnv(out).RELAY_URL).toBe("http://127.0.0.1:9")
  })

  test("with --ci, uses the names that the deploy and the smoke test read", async () => {
    const root = folder({ upstream: "api", callbackUrl: null })
    await relay("keys")
    const { out, err } = await relay("keys", "show", "--ci")
    const env = parseEnv(out)
    expect(Object.keys(env).sort()).toEqual([
      ...["CALLBACK_SECRET", "INTERNAL_SECRET", "SMOKE_KEY"],
      "TICKET_PUBLIC_KEYS",
    ])
    expect(JSON.parse(env.SMOKE_KEY ?? "")).toEqual(savedOf(root).smoke)
    expect(env.TICKET_PUBLIC_KEYS).not.toContain('"d"')
    expectNoSecret(root, err)
  })
})
