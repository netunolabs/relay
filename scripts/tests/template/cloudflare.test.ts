import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { Place } from "../../../e2e/src/outside/place.ts"
import type * as Config from "../../../packages/cli/src/config.ts"
import type * as Worker from "../../../packages/cli/src/worker.ts"
import type * as Generator from "../../../packages/cli/src/wrangler.ts"
import { newKey } from "../../../packages/contract/src/keys.ts"
import { PACKAGES } from "../../src/packages.ts"

const TEMPLATE = join(import.meta.dirname, "../../../templates/cloudflare")
const LIMIT_MS = 120_000
const QUIET = { WRANGLER_SEND_METRICS: "false" }

interface Manifest {
  version: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  cloudflare: { bindings: Record<string, { description: string }> }
}

interface Wrangler {
  /** The config as wrangler reads it, with its defaults filled in. */
  unstable_readConfig(ask: { config: string }): Record<string, unknown>
}

const manifestAt = (folder: string): Manifest =>
  JSON.parse(readFileSync(join(folder, "package.json"), "utf8"))

/** What the form of the button shows as a secret, with its starting value. */
const secretsInExample = () =>
  readFileSync(join(TEMPLATE, ".dev.vars.example"), "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split("=", 2))

const place = new Place()
let app = ""

/** A module that the template installed, not the one in this repository. */
const installed = <T>(name: string): Promise<T> => {
  const file = createRequire(join(app, "package.json")).resolve(name)
  return import(pathToFileURL(file).href)
}

/** The secrets of the embedded mode: what it cannot open without, and what your server also needs. */
async function secretNames(): Promise<string[]> {
  const { secretsOf } = await installed<typeof Generator>(
    "@netunolabs/relay/wrangler",
  )
  const { required, optional } = secretsOf({ upstream: "embedded" })
  return [...required, ...optional]
}

/** The template and what the generator would write for the same relay, both read by the template's wrangler. */
async function bothConfigs() {
  const { unstable_readConfig } = await installed<Wrangler>("wrangler")
  const { configFrom } = await installed<typeof Config>(
    "@netunolabs/relay/config",
  )
  const { wranglerFor } = await installed<typeof Worker>(
    "@netunolabs/relay/worker",
  )
  const read = (config: string) => {
    const { configPath, userConfigPath, ...rest } = unstable_readConfig({
      config,
    })
    return rest
  }
  const template = read(join(app, "wrangler.jsonc"))
  const { ALLOWED_ORIGINS } = template.vars as { ALLOWED_ORIGINS: string }
  const origins = ALLOWED_ORIGINS.split(",")
  const generated = join(app, "generated.json")
  const config = configFrom({ name: template.name, origins })
  writeFileSync(generated, JSON.stringify(wranglerFor(config)))
  return { template, wanted: read(generated) }
}

before(async () => {
  app = place.copy(TEMPLATE)
  const cli = PACKAGES.find(({ name }) => name === "@netunolabs/relay")
  assert.ok(cli)
  await place.install(app, [cli.tarball])
})

after(() => place.clear())

test("the template asks for the current version, with the wrangler of the Worker", () => {
  const { dependencies, devDependencies } = manifestAt(TEMPLATE)
  const { version } = manifestAt(join(app, "node_modules/@netunolabs/relay"))
  assert.deepEqual(dependencies, { "@netunolabs/relay": version })
  const worker = manifestAt(
    join(import.meta.dirname, "../../../packages/worker"),
  )
  assert.equal(devDependencies.wrangler, worker.devDependencies.wrangler)
})

test("wrangler.jsonc is what the generator writes, with both secrets and without the metrics or the rate limit", async () => {
  const { template, wanted } = await bothConfigs()
  assert.deepEqual(template.analytics_engine_datasets, [])
  assert.deepEqual(template.ratelimits, [])
  const secrets = { required: await secretNames() }
  assert.deepEqual(template, { ...wanted, secrets })
})

test("the form asks for what embedded mode uses, empty, and explains each field", async () => {
  const secrets = secretsInExample()
  const names = secrets.map(([name = ""]) => name)
  assert.deepEqual(names, await secretNames())
  // If someone accepted an example value, their secret would be one that everybody knows.
  for (const [name, value] of secrets) assert.equal(value, "", name)
  const { template } = await bothConfigs()
  const fields = [...names, ...Object.keys(template.vars as object)]
  const { bindings } = manifestAt(TEMPLATE).cloudflare
  assert.deepEqual(Object.keys(bindings), fields)
})

test("the command that the button runs accepts the template, with the generator's bindings", async () => {
  const line = ["npx", "wrangler", "deploy", "--dry-run"]
  const deploy = place.start(app, line, QUIET)
  await deploy.done(LIMIT_MS)
  const { wanted } = await bothConfigs()
  const { bindings } = wanted.durable_objects as {
    bindings: { name: string }[]
  }
  const { binding } = wanted.version_metadata as { binding: string }
  const vars = Object.keys(wanted.vars as object)
  const names = [...bindings.map(({ name }) => name), binding, ...vars]
  const shown = [...deploy.out.matchAll(/\benv\.(\w+)/g)].map(
    ([, name]) => name,
  )
  assert.deepEqual(shown.sort(), names.sort(), deploy.out)
})

/** What the relay of the template says about itself, with these secrets. */
async function healthWith(secrets: string): Promise<unknown> {
  writeFileSync(join(app, ".dev.vars"), secrets)
  const line = ["npx", "wrangler", "dev", "--port", "0"]
  // Every `wrangler dev` shares the machine's registry, which may already have a relay.
  const WRANGLER_REGISTRY_PATH = join(app, ".wrangler/registry")
  const dev = place.start(app, line, { ...QUIET, WRANGLER_REGISTRY_PATH })
  const [, url] = await dev.says(/Ready on (http:\S+)/, LIMIT_MS)
  const answer = await fetch(`${url}/healthz`)
  const { mode, flaw } = (await answer.json()) as Record<string, unknown>
  // With no signature, a relay that has its secret refuses the caller, and not its own config.
  const call = await fetch(`${url}/internal/keys`, { method: "POST" })
  const { code } = (await call.json()) as Record<string, unknown>
  await dev.close()
  return { mode, flaw, code }
}

test("the relay of the template starts with the secrets of .dev.vars, and without them it says so", async () => {
  const { publicJwk } = await newKey("test")
  const keys = JSON.stringify({ keys: [publicJwk] })
  const both = `TICKET_PUBLIC_KEYS='${keys}'\nINTERNAL_SECRET=${"s".repeat(32)}\n`
  assert.deepEqual(await healthWith(both), {
    ...{ mode: "embedded", flaw: null, code: "unauthenticated" },
  })
  assert.deepEqual(await healthWith("TICKET_PUBLIC_KEYS=\n"), {
    ...{ mode: "embedded", flaw: "TICKET_PUBLIC_KEYS", code: "misconfigured" },
  })
})
