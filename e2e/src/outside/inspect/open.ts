import type { Browser } from "playwright"
import type { Place } from "../place.ts"
import { Desk, shotsOf } from "./desk.ts"

const SCREEN = /http:\/\/127\.0\.0\.1:\d+\/_inspect/

/** Opens the screen at the URL that the command prints, with the `start` of the folder running. */
export async function openDesk(place: Place, chrome: Browser, app: string) {
  const said = place.start(app, [
    "npx",
    "@netunolabs/relay",
    "inspect",
    "--no-open",
  ])
  const [url] = await said.says(SCREEN)
  return Desk.open(chrome, url)
}

/** Does something and, if it fails, keeps how each page looked. */
export async function withShots(chrome: Browser, work: () => Promise<unknown>) {
  try {
    await work()
  } catch (e) {
    await shotsOf(chrome, "failure")
    throw e
  }
}
