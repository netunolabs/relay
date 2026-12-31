import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Work } from "../perform.ts"
import { freeFrom } from "../ports.ts"
import { expect } from "../steps.ts"
import { until } from "../watch.ts"
import { type Place, packed } from "./place.ts"
import { UP } from "./program.ts"
import { writeReadme } from "./readme.ts"

const APP = join(import.meta.dirname, "app")
const README = "packages/server/README.md"
const CONTRACT = "docs/your-server.md"
/** The server of each page that only answers as the agents, and where the relay calls it. */
const AGENTS = {
  [README]: ["app.mjs", "/internal/relay"],
  [CONTRACT]: ["agent.ts", "/relay"],
} as const
const LIMIT_MS = 120_000

/** `relay start` with its options, and a server of a page in its `--exec`. */
const startLine = (port: number, args: string[], server: string) => [
  ...["npx", "@netunolabs/relay", "start", "--port", `${port}`],
  ...[...args, "--exec", `node ${server}`],
]

/** The `check.mjs` of the README, next to a server that is up. */
async function check(place: Place, app: string) {
  const keys = place.start(app, ["npx", "@netunolabs/relay", "env"])
  await keys.done(LIMIT_MS)
  writeFileSync(join(app, ".env.local"), keys.out)
  const line = ["node", "--env-file=.env.local", "check.mjs"]
  await place.start(app, line).done(LIMIT_MS)
}

/** The `server.mjs` of the README, run as the README says, and checked with its `check.mjs`. */
async function followReadme(place: Place, app: string) {
  const port = await freeFrom(8810)
  const api = `http://127.0.0.1:${port + 1}`
  for (const file of ["server.mjs", "check.mjs"])
    writeReadme(app, README, file, { 3000: port + 1 })
  const args = ["--api", `${api}/internal/relay`]
  const relay = place.start(app, startLine(port, args, "server.mjs"))
  await relay.says(UP)

  const askTicket = () =>
    fetch(`${api}/api/relay/ticket`, {
      method: "POST",
      body: JSON.stringify({ room: "room", person: "user:ana" }),
    }).then(
      (res) => res.ok,
      () => false,
    )
  await until(askTicket, `a ticket from the server of ${README}`)

  await check(place, app)
  await relay.close()
}

/** A server that only answers as the agents, run as its page says, and checked the same way. */
async function followAgent(
  place: Place,
  app: string,
  page: keyof typeof AGENTS,
) {
  const [name, path] = AGENTS[page]
  const port = await freeFrom(8810)
  const root = `http://127.0.0.1:${port + 1}`
  writeReadme(app, page, name, { 3000: port + 1 })
  writeReadme(app, README, "check.mjs", { 3000: port + 1 })
  const file = join(app, "check.mjs")
  const text = readFileSync(file, "utf8")
    .replace("/internal/relay", path)
    .replace("  turn: {", '  mode: "embedded",\n  turn: {')
  expect(text.includes('mode: "embedded"'), `${README} has another check.mjs`)
  writeFileSync(file, text)
  const relay = place.start(
    app,
    startLine(port, ["--agent", `${root}${path}`], name),
  )
  await relay.says(UP)
  // Any answer will do: this server refuses what nobody signed.
  const isUp = () =>
    fetch(root).then(
      () => true,
      () => false,
    )
  await until(isUp, `the agent of ${page}`)
  await check(place, app)
  await relay.close()
}

/** The call to the relay that the contract signs with no package. */
async function followCall(place: Place, app: string) {
  const port = await freeFrom(8810)
  writeReadme(app, CONTRACT, "call.ts")
  const call = place.start(app, startLine(port, [], "call.ts"))
  await call.says(/200 \{"ok":true\}/)
  await call.end(LIMIT_MS)
}

/** An app in Node, without React or a browser, that keeps the rooms for the relay. */
export const api =
  (place: Place): Work =>
  async (step) => {
    const app = place.copy(APP)
    await step("npm installs the three packages in a Node app", () =>
      place.install(app, packed()),
    )
    await step(
      "the API in memory goes through the whole cycle in `api` mode",
      async () => {
        const port = await freeFrom(8810)
        const env = { RELAY_PORT: `${port}`, PORT: `${port + 1}` }
        await place.start(app, ["node", "api.mjs"], env).done(LIMIT_MS)
      },
    )
    await step(`the server of ${README} passes checkApi`, () =>
      followReadme(place, app),
    )
    await step(`the first server of ${README} passes checkApi`, () =>
      followAgent(place, app, README),
    )
    await step(`${CONTRACT} works with no package`, async () => {
      await followCall(place, app)
      await followAgent(place, app, CONTRACT)
    })
  }
