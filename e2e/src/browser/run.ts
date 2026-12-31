import { randomUUID } from "node:crypto"
import { type BrowserContext, chromium } from "playwright"
import { pageRoom } from "../api/tree.ts"
import { type Exit, type Outcome, perform, verdict } from "../perform.ts"
import type { Site } from "../site.ts"
import { expect, type Say } from "../steps.ts"
import { SCENARIOS } from "./scenarios.ts"
import { Screen } from "./screen.ts"
import type { Scenario } from "./stage.ts"

/** The page that opens when a scenario does not say another one. */
const HOME = "home"

/** The scenarios with one of these pieces in their name or, with none, all of them. */
export function scenariosFor(names: string[]): typeof SCENARIOS {
  const unknown = names.filter((n) => !SCENARIOS.some(([it]) => it.includes(n)))
  if (unknown.length) throw new Error(`no such scenario: ${unknown.join()}`)
  return SCENARIOS.filter(
    ([name]) => !names.length || names.some((n) => name.includes(n)),
  )
}

interface Options {
  say: Say
  /** Gets everything that is done so far, after each scenario. */
  save?: (outcomes: Outcome[]) => void
}

/** Runs these scenarios in the installed Chrome: nothing to download. */
export async function browse(
  { url, backstage }: Site,
  chosen: typeof SCENARIOS,
  { say, save }: Options,
): Promise<{ outcomes: Outcome[]; exit: Exit }> {
  const browser = await chromium.launch({ channel: "chrome" })

  /** A scenario in a workspace of its own. Its browsers close with it, also when it fails. */
  const play = async (run: Scenario) => {
    const space = randomUUID()
    const computers: BrowserContext[] = []
    const screens: Screen[] = []
    const computer = async () => {
      const ctx = await browser.newContext({ baseURL: url })
      computers.push(ctx)
      return ctx
    }
    try {
      const note = await run({
        backstage,
        workspace: space,
        room: pageRoom(space, HOME),
        computer,
        open: async (name, { on, prepare, stays = true, ...rest } = {}) => {
          const visit = { name, space, page: HOME, ...rest }
          const ctx = on ?? (await computer())
          const screen = await Screen.open(ctx, visit, prepare)
          screens.push(screen)
          if (stays) await screen.ready()
          return screen
        },
      })
      const errors = screens.flatMap((s) => s.errors)
      expect(!errors.length, `the page complained: ${errors.join(" | ")}`)
      return note
    } finally {
      await Promise.all(computers.map((ctx) => ctx.close()))
    }
  }

  try {
    const outcomes = await perform(
      chosen.map(([name, run]) => [
        "browser",
        (step) => step(name, () => play(run)),
      ]),
      say,
      { save },
    )
    return { outcomes, exit: verdict(outcomes, say) }
  } finally {
    await browser.close()
  }
}
