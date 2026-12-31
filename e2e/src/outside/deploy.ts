import { writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Work } from "../perform.ts"
import { freeFrom } from "../ports.ts"
import { expect } from "../steps.ts"
import { until } from "../watch.ts"
import { Cloud } from "./cloud.ts"
import { type Place, packed } from "./place.ts"
import { UP } from "./program.ts"
import { configIn, writeReadme } from "./readme.ts"

const APP = join(import.meta.dirname, "app")
const README = "README.md"
const LIMIT_MS = 120_000

const answers = (url: string) =>
  fetch(url).then(
    () => true,
    () => false,
  )

/** From `relay start` to `relay deploy`, as the root README tells it, with the cloud on this computer. */
export const deploy =
  (place: Place): Work =>
  async (step) => {
    const app = place.copy(APP, "deploy")
    const port = await freeFrom(8810)
    const mine = `http://127.0.0.1:${port + 1}`
    const cloud = await Cloud.open(place)
    const relay = async (...args: string[]) => {
      const program = place.start(
        app,
        ["npx", "@netunolabs/relay", ...args],
        cloud.env,
      )
      await program.done(LIMIT_MS)
      return program.out
    }
    /** Someone enters a room with a ticket from the server of the README, and writes. */
    const visit = async () => {
      await until(() => answers(mine), `the server of ${README}`)
      const line = ["node", "visit.mjs", `${mine}/api/relay/ticket`]
      await place.start(app, line, cloud.env).done(LIMIT_MS)
    }

    await step("npm installs the three packages, for the deploy", async () => {
      await place.install(app, packed())
      cloud.serve(app)
      writeReadme(app, README, "server.mjs", { 3000: port + 1 })
    })
    await step(`the server of ${README} opens the rooms of start`, async () => {
      const args = ["--port", `${port}`, "--exec", "node server.mjs"]
      const start = place.start(app, [
        "npx",
        "@netunolabs/relay",
        "start",
        ...args,
      ])
      await start.says(UP)
      await visit()
      await start.close()
    })
    await step(
      `the netuno-relay.json of ${README} deploys, and the smoke passes`,
      async () => {
        const config = { ...configIn(README), url: cloud.url }
        writeFileSync(join(app, "netuno-relay.json"), JSON.stringify(config))
        const said = await relay("keys")
        expect(
          said.includes("relay deploy"),
          "`keys` did not say the next step",
        )
        const last = `The relay is live at ${cloud.url}`
        expect((await relay("deploy")).includes(last), `"${last}" is missing`)
      },
    )
    await step(
      "with what `keys show` prints, the same server opens the live rooms",
      async () => {
        writeFileSync(join(app, ".env.local"), await relay("keys", "show"))
        const line = ["node", "--env-file=.env.local", "server.mjs"]
        const server = place.start(app, line)
        await visit()
        // The new key goes next to the old one, which the server still signs with.
        await relay("keys", "add")
        await relay("deploy", "--no-smoke")
        // It is the live relay that confirms it was deployed.
        const said = await relay("keys")
        const isSure =
          said.includes("the new one is deployed") &&
          !said.includes("What follows is only what this folder knows")
        expect(isSure, `\`keys\` said: ${said}`)
        await visit()
        await server.close()
      },
    )
  }
