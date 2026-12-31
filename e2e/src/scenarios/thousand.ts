import { knock } from "../../../packages/cli/src/cloud/smoke/guest.ts"
import { askTicket } from "../api/tickets.ts"
import type { Backstage } from "../backstage.ts"
import { type Step, same } from "../steps.ts"
import { inTurns } from "../turns.ts"
import { until } from "../watch.ts"
import { type Rig, within } from "./rig.ts"
import { newRoom, Tab } from "./tab.ts"

const OUT_MS = 30_000
const AT_ONCE = 40
const SPARES = 20

/** A person with many open rooms signs out: they leave every room, and come back to none. */
export async function thousand(
  backstage: Backstage,
  step: Step,
  { isFull }: Rig,
) {
  const count = isFull ? 1_000 : 100
  const rooms = Array.from({ length: count }, newRoom)
  const leo = new Tab(backstage, "leo")
  const isOut = (room: string) => leo.phases(room).at(-1)?.startsWith("closed")
  try {
    await step(`a person enters ${count} rooms`, async () => {
      await inTurns(rooms, AT_ONCE, (room) => leo.join(room))
      const lost = rooms.filter((room) => leo.drops(room).length)
      same(lost, [], "the rooms that dropped them on the way in")
    })

    const session = await leo.login()
    const spares = new Map<string, string>()
    await inTurns(rooms.slice(0, SPARES), AT_ONCE, async (room) => {
      const ask = { room, person: leo.person, session }
      spares.set(room, (await askTicket(backstage.url, ask)).ticket)
    })

    await step("they sign out, and leave every room", async () => {
      const began = Date.now()
      const last = until(() => rooms.every(isOut), "leaving them all", {
        ms: 3 * OUT_MS,
      }).then(() => Date.now() - began)
      const [took] = await Promise.all([last, backstage.signOut(session)])
      const ends = new Set(rooms.map((room) => leo.phases(room).at(-1)))
      same([...ends], ["closed unauthenticated"], "how each screen was left")
      return within("the last room, in ms", took, OUT_MS)
    })

    await step(
      "none is left, and an old ticket does not come back",
      async () => {
        const kept: string[] = []
        await inTurns(rooms, AT_ONCE, async (room) => {
          const people = await backstage.relay.room(room).getPeople()
          if (people.length) kept.push(room)
        })
        same(kept, [], "the rooms where the relay still sees them")
        await inTurns([...spares], AT_ONCE, async ([room, ticket]) =>
          same(await knock(backstage.relayUrl, room, ticket), "kicked", room),
        )
        return `${spares.size} old tickets refused`
      },
    )
  } finally {
    leo.leave()
  }
}
