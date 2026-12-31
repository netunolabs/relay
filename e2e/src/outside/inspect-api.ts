import type { Work } from "../perform.ts"
import { freeFrom } from "../ports.ts"
import { same } from "../steps.ts"
import { openDesk, withShots } from "./inspect/open.ts"
import { ROOM } from "./inspect/panels.ts"
import { Story } from "./inspect/story.ts"
import { calls, isDown, losesTheAnswer } from "./inspect/upstream.ts"
import { type Place, packed } from "./place.ts"
import { pageOf, UP } from "./program.ts"
import { writeReadme } from "./readme.ts"
import { copied, openChrome } from "./setup.ts"
import { assertQuiet, twoTabs } from "./tab.ts"

const README = "packages/server/README.md"

/** The screen in `api` mode: the server of the README keeps the room, and is the one that fails. */
export const inspectApi =
  (place: Place): Work =>
  async (step) => {
    const chrome = await openChrome(place)
    const { app, port, args } = await copied(place, "inspect-api")
    await step("npm installs the three packages, for `api` mode", () =>
      place.install(app, packed()),
    )
    const mine = await freeFrom(port + 1)
    writeReadme(app, README, "server.mjs", { 3000: mine })
    const api = `http://127.0.0.1:${mine}/internal/relay`
    const line = ["npx", "@netunolabs/relay", "start", ...args, "--api", api]
    const relay = place.start(app, [...line, "--exec", "node server.mjs"])
    await relay.says(UP)
    await withShots(chrome, async () => {
      const page = await pageOf(place.start(app, ["npx", "vite"]))
      const desk = await openDesk(place, chrome, app)
      const tabs = await twoTabs(chrome, page)
      const story = new Story(tabs, "messages.")
      const scene = { desk, story }
      await story.tells("beginning")
      await story.asks(story.one, "anyone there?")
      await story.isWhole()
      await step("each call to the API, with what was sent and received", () =>
        calls(desk),
      )
      await step("the API down: the room keeps, and delivers later", () =>
        isDown(scene),
      )
      await step("the API saves, and the answer is lost: nothing twice", () =>
        losesTheAnswer(scene),
      )
      await step(
        "the room comes back from the API, with the whole story",
        async () => {
          await desk.lines(ROOM)
          await desk.provokes("Cool down", "Cool the room down")
          await story.isWhole()
          await story.isWhole(await tabs.open("Third tab"))
          same(desk.strays, [], "what the screen asked for outside")
          assertQuiet(desk, ...tabs.both)
        },
      )
    })
  }
