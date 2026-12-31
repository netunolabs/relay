import type { Browser } from "playwright"
import type { Work } from "../perform.ts"
import { expect } from "../steps.ts"
import { type Place, packed } from "./place.ts"
import { type Program, pageOf, UP } from "./program.ts"
import { copied, made, openChrome } from "./setup.ts"
import { snippets } from "./snippets.ts"
import { assertQuiet, type Tabs, twoTabs } from "./tab.ts"

async function writeTogether({ one, two }: Tabs) {
  await one.writes("Once upon a time")
  await two.reads("Once upon a time")
  await two.seesCaretOf(await one.name())
  await two.writes(", in a faraway place")
  await one.reads("Once upon a time, in a faraway place")
}

async function talk({ one, both }: Tabs) {
  await one.posts("anyone there?")
  await Promise.all(both.map((tab) => tab.isAnswered("anyone there?")))
}

async function fall({ one, two, both }: Tabs, relay: Program) {
  await Promise.all(both.map((tab) => tab.says("Connected")))
  relay.signal("SIGKILL")
  await relay.exit
  await Promise.all(both.map((tab) => tab.isOffline()))
  await one.writes(", with no connection")
  await one.reads("place, with no connection")
  await two.hears("anyone there?")
}

async function comeBack({ one, two, both, open }: Tabs) {
  await Promise.all(both.map((tab) => tab.says("Connected")))
  await two.reads("place, with no connection")
  // The first two have a copy: only a new one proves what was on disk.
  const three = await open("a new tab")
  await three.reads("Once upon a time, in a faraway place, with no connection")
  await three.isAnswered("anyone there?")
  await three.posts("still there?")
  await one.isAnswered("still there?")
  assertQuiet(...both, three)
}

async function meetInNone(chrome: Browser, url: string) {
  const { ctx, both } = await twoTabs(chrome, url)
  for (const tab of both) {
    await tab.isTold("in none mode, which keeps no docs")
    await tab.hears("in none mode, which keeps no conversations")
  }
  assertQuiet(...both)
  await ctx.close()
}

/** The React example as someone who copies it sees it: from `npm install` to a relay that crashes. */
export const example =
  (place: Place): Work =>
  async (step) => {
    const chrome = await made(step, "the Chrome of this machine opens", () =>
      openChrome(place),
    )
    const { app, port, args } = await copied(place, "react")
    const start = async (...more: string[]) => {
      const line = ["npx", "@netunolabs/relay", "start", ...args, ...more]
      const relay = place.start(app, line)
      await relay.says(UP)
      return relay
    }

    await step("npm installs the three packages in the example", () =>
      place.install(app, packed()),
    )
    await step("the types of the example check, and it builds", () =>
      place.build(app),
    )
    const first = await made(
      step,
      "`npx @netunolabs/relay start` starts",
      start,
    )
    const tabs = await made(
      step,
      "two tabs see each other, with the pointer",
      async () =>
        twoTabs(
          chrome,
          await pageOf(place.start(app, ["npx", "vite", "preview"])),
        ),
    )
    await step("what one writes in the doc shows up in the other", () =>
      writeTogether(tabs),
    )
    await step("the conversation and the agent's answer reach both", () =>
      talk(tabs),
    )
    await step("the relay dies, and the tabs wait and lose nothing", () =>
      fall(tabs, first),
    )
    const second = await made(step, "it starts again in the same folder", start)
    await step("the tabs come back by themselves, with what was missing", () =>
      comeBack(tabs),
    )
    await step("a Ctrl+C closes the relay without an error", async () => {
      await tabs.ctx.close()
      const code = await second.close()
      // On Linux `npx` opens the relay through a `sh`, which also hears the Ctrl+C and dies of it.
      expect(code === 0 || code === "SIGINT", `it exited with ${code}`)
      const [, after = ""] = second.out.split("Ctrl+C to stop")
      expect(!after.trim(), `it said on the way out: ${after}`)
    })
    await step(
      "in `none` mode there is only the presence, and the page says why",
      async () => {
        const both = await start("--mode", "none", "--exec", "vite")
        await meetInNone(chrome, await pageOf(both))
        await both.close()
      },
    )
    await made(step, "it starts for the apps of the READMEs", start)
    await snippets({ place, step, chrome, app, port })
  }
