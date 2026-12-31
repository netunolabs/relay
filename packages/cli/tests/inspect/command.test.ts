import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { delimiter, join } from "node:path"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"
import * as examples from "../../src/inspect/examples.ts"
import { serveSource } from "../../src/inspect/http/serve.ts"
import { keysIn } from "../../src/local/keys.ts"
import { main } from "../../src/main.ts"
import { freePort, Running, startIn } from "../running.ts"
import { until } from "../tab.ts"
import { temporary } from "../temporary.ts"
import { ask } from "../web.ts"

let out = ""
let err = ""
beforeEach(() => {
  out = ""
  err = ""
  vi.spyOn(process.stdout, "write").mockImplementation((piece) => {
    out += piece
    return true
  })
  vi.spyOn(console, "error").mockImplementation((line) => {
    err += `${line}\n`
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const inFolder = (root: string) =>
  vi.spyOn(process, "cwd").mockReturnValue(root)

/** A folder where a `start` ran before, on this port. */
async function visited(port: number) {
  const root = temporary()
  mkdirSync(join(root, ".relay"))
  await keysIn(join(root, ".relay"), `http://127.0.0.1:${port}`)
  return root
}

describe("relay inspect without a start", () => {
  test("in a folder that never had one, says what to run", async () => {
    inFolder(temporary())
    expect(await main(["inspect", "--no-open"])).toBe(1)
    expect(err).toMatch(
      /^relay: no `relay start` is running in this folder\. Run/,
    )
    expect(out).toBe("")
  })

  test("does the same with one that has closed", async () => {
    const port = await freePort()
    inFolder(await visited(port))
    expect(await main(["inspect", "--no-open"])).toBe(1)
    expect(err).toContain(`nothing answers at http://127.0.0.1:${port}`)
    expect(err).toContain("Run `npx @netunolabs/relay start`")
  })

  test.for<[args: string[], why: string]>([
    [["--content"], "--content only works with --prod"],
    [["--port", "80"], "--port only works with --prod"],
    [["--prod", "--port", "x"], '"x"'],
    [["room"], 'unexpected argument "room"'],
  ])("refuses %j", async ([args, why]) => {
    expect(await main(["inspect", ...args])).toBe(2)
    expect(err).toContain(why)
  })
})

describe("relay inspect with a start", { timeout: 60_000 }, () => {
  test("prints the URL and opens it, and does not mix up the folders", async () => {
    const root = temporary()
    const running = await startIn(root)
    onTestFinished(() => void running.stop())
    const url = `${running.url}/_inspect`

    const quiet = new Running(root, ["inspect", "--no-open"])
    expect(await quiet.exit).toBe(0)
    expect(quiet.out).toBe(`The screen is at ${url}\n`)

    const tools = temporary()
    const opened = join(tools, "opened")
    for (const name of ["open", "xdg-open"]) {
      writeFileSync(
        join(tools, name),
        `#!/bin/sh\nprintf %s "$1" > '${opened}'\n`,
      )
      chmodSync(join(tools, name), 0o755)
    }
    vi.stubEnv("PATH", `${tools}${delimiter}${process.env.PATH}`)
    const loud = new Running(root, ["inspect"])
    expect(await loud.exit).toBe(0)
    await until(
      () => existsSync(opened) && readFileSync(opened, "utf8"),
      "it opens",
    )
    expect(readFileSync(opened, "utf8")).toBe(url)

    inFolder(await visited(Number(new URL(running.url).port)))
    expect(await main(["inspect", "--no-open"])).toBe(1)
    expect(err).toMatch(/is the one of .+\.relay\. Run/)
  })
})

describe("the screen of the live relay", () => {
  test("opens on a port of its own, behind the same guard", async () => {
    const source = { status: async () => examples.status }
    const served = await serveSource(source, 0)
    onTestFinished(() => served.close())
    const { origin, port } = new URL(served.url)
    const status = `${origin}/_inspect/api/status`
    expect(JSON.parse((await ask(status)).body)).toEqual(examples.status)
    for (const headers of [
      { host: `evil.com:${port}` },
      { origin: "https://evil.com" },
    ] as Record<string, string>[])
      expect((await ask(status, { headers })).status).toBe(403)
    const home = await ask(origin)
    expect([home.status, home.headers.location]).toEqual([302, "/_inspect"])
    const chaos = await ask(`${origin}/_inspect/api/chaos`, {
      ...{ method: "POST", headers: { "x-realtime-inspect": "1" }, body: "{}" },
    })
    expect(chaos.status).toBe(404)
    expect(JSON.parse(chaos.body).code).toBe("not_here")
  })

  test("suggests another port when its own is in use", async () => {
    const source = { status: async () => examples.status }
    const served = await serveSource(source, 0)
    onTestFinished(() => served.close())
    const port = Number(new URL(served.url).port)
    await expect(serveSource(source, port)).rejects.toThrow(/--port \d+$/)
  })
})
