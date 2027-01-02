import { mkdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs"
import { SourceMap, type SourceMapPayload } from "node:module"
import { join, resolve } from "node:path"
import { build } from "esbuild"
import { expect, onTestFinished, test } from "vitest"
import { findWrangler, runWrangler } from "../src/cloud/wrangler.ts"
import { buildInto } from "../src/compile.ts"
import { Stop } from "../src/local/stop.ts"
import { startFrom } from "./running.ts"
import { Tab, until } from "./tab.ts"
import { temporary } from "./temporary.ts"

const CLI = join(import.meta.dirname, "..")

/** The package as it is installed: bundled code, the Worker built, and only Miniflare outside. */
async function installed(): Promise<string> {
  const root = realpathSync(temporary())
  const dist = join(root, "dist")
  await build({
    entryPoints: {
      ...{ bin: "src/bin.ts" },
      "reader-child": "src/inspect/disk/reader-child.ts",
    },
    ...{ absWorkingDir: CLI, outdir: dist },
    ...{ bundle: true, splitting: true, format: "esm", platform: "node" },
    ...{ external: ["miniflare", "esbuild"], outExtension: { ".js": ".mjs" } },
    logLevel: "error",
  })
  await buildInto(join(dist, "worker"))
  mkdirSync(join(root, "node_modules"))
  const miniflare = realpathSync(join(CLI, "node_modules", "miniflare"))
  symlinkSync(miniflare, join(root, "node_modules", "miniflare"))
  return join(dist, "bin.mjs")
}

test("outside this repository, start runs the Worker it ships with, and the screen reads the disk", {
  timeout: 60_000,
}, async () => {
  const running = await startFrom(await installed(), temporary())
  onTestFinished(() => void running.stop())
  const ana = await new Tab(running.url, "ana", "room").entered()
  const chat = await ana.chat()
  chat.conversation.post({ text: "hi", to: ["agent:echo"] })
  await until(() => chat.said.length === 2, "the answer")
  const api = `${running.url}/_inspect/api`
  const { rooms } = await (await fetch(`${api}/rooms`)).json()
  expect(rooms).toMatchObject([{ room: "room", heat: "hot" }])
  ana.leave()
  expect(await running.stop()).toBe(0)
})

const WORKER = join(CLI, "../worker")
const mapIn = (dir: string): SourceMapPayload =>
  JSON.parse(readFileSync(join(dir, "index.js.map"), "utf8"))

test("a stack trace of the live relay points at the source of the Worker", {
  timeout: 60_000,
}, async () => {
  const root = realpathSync(temporary())
  const dist = join(root, "dist")
  await buildInto(dist)
  const { sources, sourcesContent } = mapIn(dist)
  expect(sources.filter((path) => path && resolve(path) === path)).toEqual([])
  expect(sourcesContent).toBeUndefined()

  // The real wrangler bundles the file again, and uploads the map that it makes.
  const stop = new Stop()
  onTestFinished(() => stop.forget())
  const out = join(root, "out")
  const { isDone, said } = await runWrangler(findWrangler([CLI], {}), {
    args: [
      ...["deploy", "--dry-run", "--outdir", out],
      ...["--config", join(dist, "wrangler.jsonc")],
    ],
    ...{ cwd: root, env: { ...process.env, HOME: root }, stop, isQuiet: true },
    report: join(root, "report.ndjson"),
  })
  expect(isDone, said).toBe(true)
  const logged = '"alarm-failed"'
  const code = readFileSync(join(out, "index.js"), "utf8").split("\n")
  const line = code.findIndex((one) => one.includes(logged))
  const column = code[line]?.indexOf(logged) ?? -1
  const found = new SourceMap(mapIn(out)).findEntry(line, column)
  if (!("originalLine" in found)) throw new Error("the line is not in the map")
  expect(found.originalSource).toMatch(/\/src\/room\/room\.ts$/)
  const source = readFileSync(join(WORKER, "src/room/room.ts"), "utf8")
  expect(source.split("\n")[found.originalLine]).toContain(logged)
})
