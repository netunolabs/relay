import { until } from "../../browser/screen.ts"
import { expect } from "../../steps.ts"
import type { Desk } from "./desk.ts"
import { ROOM } from "./panels.ts"
import type { Scene } from "./troubles.ts"

const LATE = "Whoever keeps the room does not confirm"

const callsOf = (desk: Desk, route: RegExp) =>
  desk.rows("Calls").filter({ hasText: route })

/** What leaves the room for whoever keeps it, and what comes back. */
export async function calls(desk: Desk) {
  await desk.opens(ROOM, "Calls")
  for (const [route, went, back] of [
    [/state/, /Sent/, /Received[\s\S]+last/],
    [/sync/, /Sent[\s\S]+example/, /Received[\s\S]+(last|seq)/],
    [/turn/, /Sent[\s\S]+anyone there\?/, /Received[\s\S]+I read/],
  ] as const) {
    await callsOf(desk, route).first().click()
    await desk.sees(went, desk.detail)
    await desk.sees(back, desk.detail)
  }
  await desk.shot("calls-api")
}

async function breaks(desk: Desk, how: string, want: RegExp) {
  const card = desk.card("API")
  await desk.openChaos()
  await desk.picks("Route", "sync", card)
  await desk.picks("What happens", how, card)
  await desk.picks("For how long", "until cleared", card)
  const said = await desk.provokes("API", "Provoke")
  expect(want.test(said), `the screen said "${said}"`)
}

export async function isDown({ desk, story }: Scene) {
  await desk.follows(ROOM)
  await breaks(desk, "answers an error", /sync answers 503/)
  await story.tells("no-api")
  await desk.sees(LATE)
  await desk.shot("api-down")
  await desk.undoesAll()
  await desk.loses(LATE)
  await story.isWhole()
}

export async function losesTheAnswer({ desk, story }: Scene) {
  await breaks(desk, "saves, and the answer is lost", /the answer is lost/)
  await story.tells("twice")
  await desk.opens(ROOM, "Calls")
  const lost = callsOf(desk, /arrived, and the answer was lost/)
  await until(async () => (await lost.count()) > 1, "the room sending again")
  await desk.undoesAll()
  await desk.opens(ROOM, "Content")
  await desk.loses(LATE)
}
