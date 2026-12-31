import { expect } from "../../steps.ts"
import type { Place } from "../place.ts"
import { ROOM } from "./panels.ts"
import type { Scene } from "./troubles.ts"

const LIMIT_MS = 30_000

/** `relay chaos` and the screen drive the same `start`. */
export async function followsTheTerminal(
  { desk, story }: Scene,
  { place, app }: { place: Place; app: string },
) {
  const chaos = async (...args: string[]) => {
    const program = place.start(app, [
      "npx",
      "@netunolabs/relay",
      "chaos",
      ...args,
    ])
    await program.done(LIMIT_MS)
    return program.out
  }
  await desk.openChaos()
  await chaos("freeze", ROOM, "--for", "60s")
  await desk.hasFault(`everyone in ${ROOM}: nothing gets through`)
  const listed = await chaos("list")
  expect(listed.includes(`everyone in ${ROOM}`), `\`list\` said ${listed}`)
  await story.writes(story.one, "from-the-terminal")
  await chaos("clear")
  await desk.isOver()
  await story.two.reads("from-the-terminal")
}
