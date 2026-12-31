import type { Work } from "../perform.ts"
import { same } from "../steps.ts"
import { openDesk, withShots } from "./inspect/open.ts"
import * as panels from "./inspect/panels.ts"
import { Story } from "./inspect/story.ts"
import { followsTheTerminal } from "./inspect/terminal.ts"
import { aim, PROOFS, provesThemAll } from "./inspect/troubles.ts"
import { type Place, packed } from "./place.ts"
import { pageOf, UP } from "./program.ts"
import { copied, made, openChrome } from "./setup.ts"
import { assertQuiet, twoTabs } from "./tab.ts"

/** How the example agent ends every answer. */
const GOODBYE = "use your own with --agent."

/** The screen of `relay inspect`, with two tabs of the example on the other side. */
export const inspect =
  (place: Place): Work =>
  async (step) => {
    const chrome = await openChrome(place)
    const { app, args } = await copied(place, "inspect")
    await step("npm installs the three packages, for the screen", () =>
      place.install(app, packed()),
    )
    const line = [
      "npx",
      "@netunolabs/relay",
      "start",
      ...args,
      "--exec",
      "vite",
    ]
    const relay = place.start(app, line)
    await relay.says(UP)
    await withShots(chrome, async () => {
      const desk = await made(step, "the screen opens, without internet", () =>
        openDesk(place, chrome, app),
      )
      await step("with nobody there, it says how to enter", async () => {
        await desk.sees("Nobody has entered yet")
        await desk.shot("empty")
      })
      const tabs = await twoTabs(chrome, await pageOf(relay))
      const story = new Story(tabs, GOODBYE)
      const scene = { desk, story }
      await story.tells("beginning")
      await story.asks(story.one, "anyone there?")
      await story.isWhole()
      await step("the rooms", () => panels.rooms(desk))
      await step("the people", () => panels.people(desk, story))
      await step("the content", () => panels.content(desk, "beginning"))
      await step("the frames", () => panels.frames(desk, story))
      await step("the calls", () => panels.calls(desk))
      await step("the SQL", () => panels.sql(desk))
      await step("the metrics", () => panels.metrics(desk))
      await step("no signature", () => panels.secrets(desk))
      await step("every button has its proof", () => provesThemAll(scene))
      for (const [button, proof] of Object.entries(PROOFS))
        await step(`"${button}"`, async () => {
          await aim(scene, button)
          await proof(scene, button)
          await story.isWhole()
        })
      await step("the logs", () => panels.logs(desk))
      await step("what the terminal provokes shows on the screen", () =>
        followsTheTerminal(scene, { place, app }),
      )
      await step(
        "whoever arrives at the end reads the whole story",
        async () => {
          await story.isWhole(await tabs.open("Third tab"))
          await panels.content(desk, "mid-restart")
          same(desk.strays, [], "what the screen asked for outside")
          assertQuiet(desk, ...tabs.both)
        },
      )
    })
  }
