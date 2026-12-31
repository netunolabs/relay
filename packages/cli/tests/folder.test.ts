import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { newSaved } from "../src/cloud/keys.ts"
import { openFolder, openTemporary } from "../src/local/folder.ts"
import { envOf, keysIn, publicKeysOf, savedKeys } from "../src/local/keys.ts"
import { temporary } from "./temporary.ts"

const URL = "http://127.0.0.1:8790"
const modeOf = (path: string) => statSync(path).mode & 0o777

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("the .relay folder", () => {
  test("is created outside git", () => {
    const { path, close } = openFolder(temporary())
    close()
    const ignore = readFileSync(join(path, ".gitignore"), "utf8")
    expect(ignore.split("\n")).toContain("*")
  })

  test("does not rewrite the .gitignore it has: another command may be reading it", () => {
    const root = temporary()
    const { path, close } = openFolder(root)
    close()
    const file = join(path, ".gitignore")
    const text = `${readFileSync(file, "utf8")}# mine\n`
    writeFileSync(file, text)
    openFolder(root).close()
    expect(readFileSync(file, "utf8")).toBe(text)
  })

  test("comes back with the same rooms and the same keys", async () => {
    const root = temporary()
    const one = openFolder(root)
    const before = await keysIn(one.path, URL)
    mkdirSync(one.state)
    one.close()
    const two = openFolder(root)
    expect(existsSync(two.state)).toBe(true)
    expect(await keysIn(two.path, URL)).toEqual(before)
    two.close()
  })

  test("with --reset, loses the rooms and keeps the keys", async () => {
    const folder = openFolder(temporary())
    const before = await keysIn(folder.path, URL)
    mkdirSync(join(folder.state, "do"), { recursive: true })
    folder.reset()
    expect(existsSync(folder.state)).toBe(false)
    expect(await keysIn(folder.path, URL)).toEqual(before)
    folder.close()
  })

  test("does not touch a folder with the same name that belongs to something else", () => {
    const root = temporary()
    const state = join(root, ".relay", "state")
    mkdirSync(state, { recursive: true })
    expect(() => openFolder(root)).toThrow("the relay did not create it")
    writeFileSync(join(root, ".relay", ".gitignore"), "node_modules\n")
    expect(() => openFolder(root)).toThrow("the relay did not create it")
    expect(existsSync(state)).toBe(true)
  })

  test("opens when it only holds a keys file of ours, and not when it holds another file", async () => {
    const root = temporary()
    const path = join(root, ".relay")
    mkdirSync(path)
    writeFileSync(join(path, "cloud.json"), '{"region":"gru"}')
    expect(() => openFolder(root)).toThrow("the relay did not create it")
    writeFileSync(join(path, "cloud.json"), JSON.stringify(await newSaved()))
    openFolder(root).close()
    expect(existsSync(join(path, ".gitignore"))).toBe(true)
  })

  test("also refuses a file with that name", () => {
    const root = temporary()
    writeFileSync(join(root, ".relay"), "")
    expect(() => openFolder(root)).toThrow("the relay did not create it")
  })

  test("belongs to one `relay start` at a time", () => {
    const root = temporary()
    const one = openFolder(root)
    expect(() => openFolder(root)).toThrow("a `relay start` is already running")
    one.close()
    openFolder(root).close()
  })

  test("with --ephemeral, goes away whole on close", async () => {
    const folder = openTemporary()
    await keysIn(folder.path, URL)
    folder.close()
    expect(existsSync(dirname(folder.path))).toBe(false)
  })

  test("left by a killed --ephemeral, goes away with the next one", async () => {
    const parent = temporary()
    vi.stubEnv("TMPDIR", parent)
    const left = (name: string) => openFolder(join(parent, name))
    const [dead, alive, starting, other] = [
      left("relay-ephemeral-a"),
      left("relay-ephemeral-b"),
      left("relay-ephemeral-c"),
      left("other"),
    ]
    for (const { path } of [dead, alive, other]) await keysIn(path, URL)
    for (const { close } of [dead, starting, other]) close()
    const next = openTemporary()
    expect(existsSync(dirname(dead.path))).toBe(false)
    for (const { path } of [alive, starting, other, next])
      expect(existsSync(path)).toBe(true)
    alive.close()
    next.close()
  })

  test("put by another account in the same temporary folder, stays where it is", async () => {
    const parent = temporary()
    vi.stubEnv("TMPDIR", parent)
    const theirs = openFolder(join(parent, "relay-ephemeral-a"))
    await keysIn(theirs.path, URL)
    theirs.close()
    const me = vi.spyOn(process, "getuid").mockReturnValue(-1)
    openTemporary().close()
    expect(existsSync(theirs.path)).toBe(true)
    me.mockRestore()
    openTemporary().close()
    expect(existsSync(theirs.path)).toBe(false)
  })
})

describe("the keys", () => {
  test("only the owner of the file reads them, even after someone opens it to others", async () => {
    const folder = temporary()
    await keysIn(folder, URL)
    const file = join(folder, "keys.json")
    expect(modeOf(file)).toBe(0o600)
    chmodSync(file, 0o644)
    await keysIn(folder, URL)
    expect(modeOf(file)).toBe(0o600)
  })

  test("follow the URL of the last start", async () => {
    const root = temporary()
    const { path, close } = openFolder(root)
    const before = await keysIn(path, URL)
    const url = "http://127.0.0.1:9000"
    await keysIn(path, url)
    close()
    expect(savedKeys(root)).toEqual({ ...before, url })
  })

  test("a damaged file stops here, and is not replaced with other keys", async () => {
    const folder = temporary()
    const file = join(folder, "keys.json")
    for (const wrong of ["{", "{}", '{"key":{}}']) {
      writeFileSync(file, wrong)
      await expect(keysIn(folder, URL)).rejects.toThrow("cannot read")
      expect(readFileSync(file, "utf8")).toBe(wrong)
    }
  })

  test("without a start before, say what to run", () => {
    expect(() => savedKeys(temporary())).toThrow(
      "run `npx @netunolabs/relay start`",
    )
  })

  test("give the Worker only the public half", async () => {
    const keys = await keysIn(temporary(), URL)
    const { d, x } = keys.key
    expect(publicKeysOf(keys)).toContain(x)
    expect(publicKeysOf(keys)).not.toContain(d)
    expect(JSON.parse(`${envOf(keys).RELAY_TICKET_KEY}`)).toEqual(keys.key)
  })
})
