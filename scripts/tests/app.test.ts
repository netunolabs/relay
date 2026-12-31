import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { appHere } from "../src/app.ts"
import { entriesOf, manifestIn, run } from "../src/packages.ts"

const CLIENT = "@netunolabs/relay-client"
const app = appHere()
const node = (...args: string[]) => run(process.execPath, args, { cwd: app })

test("each entry point of the client opens in Node, without `window`", async () => {
  assert.equal("window" in globalThis, false)
  for (const [, to] of entriesOf(manifestIn(app, CLIENT)))
    await import(pathToFileURL(join(app, "node_modules", CLIENT, to)).href)
})

test("React and Tiptap render on the server", async () => {
  const { stdout } = await node("render.ts")
  assert.match(stdout, /aria-label="connecting true false"/)
  assert.match(stdout, /<main>/)
})

/** The type errors of one of the projects of the app. */
async function errorsIn(config: string): Promise<string[]> {
  const tsc = join(import.meta.dirname, "../node_modules/.bin/tsc")
  const { stdout } = await run(tsc, ["-p", config, "--pretty", "false"], {
    cwd: app,
  }).catch((e) => e as { stdout: string })
  // The errors inside the `.d.ts` of other projects are not ours.
  return stdout
    .split("\n")
    .filter((line) => /error TS/.test(line))
    .filter((line) => !/^node_modules\/(?!@netunolabs\/)/.test(line))
}

test("the types work in an app, with the ones it declares", async () => {
  assert.deepEqual(await errorsIn("tsconfig.json"), [])
})

test("an app can export what it gets from an entry point", async () => {
  // One file at a time: next to another entry point, one that does not name a type would borrow it.
  for (const file of readdirSync(join(app, "exports"))) {
    const config = {
      extends: "./tsconfig.json",
      compilerOptions: { declaration: true },
      include: [join("exports", file)],
    }
    writeFileSync(join(app, "tsconfig.exports.json"), JSON.stringify(config))
    assert.deepEqual(await errorsIn("tsconfig.exports.json"), [], file)
  }
})

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1")
  await once(probe, "listening")
  const address = probe.address()
  probe.close()
  if (!address || typeof address === "string") throw new Error("no port")
  return address.port
}

const LIMIT = { timeout: 60_000 }

test(
  "an installed `relay start` serves two tabs and the agent",
  LIMIT,
  async (t) => {
    const port = String(await freePort())
    const bin = join(app, "node_modules/@netunolabs/relay/dist/bin.js")
    const args = ["start", "--port", port, "--ephemeral"]
    const relay = spawn(bin, args, { cwd: app })
    t.after(() => relay.kill())
    let said = ""
    const isUp = new Promise<void>((done, fail) => {
      const hear = (piece: Buffer) => {
        said += piece
        if (said.includes("The relay is live")) done()
      }
      relay.stdout.on("data", hear)
      relay.stderr.on("data", hear)
      relay.on("close", () => fail(new Error(`it exited: ${said}`)))
    })
    await isUp
    await node("tabs.ts", `http://127.0.0.1:${port}`)
    relay.kill()
    const [code] = await once(relay, "close")
    assert.equal(code, 0, said)
  },
)
