import { isAgent } from "@netunolabs/relay-contract"
import { showAgent } from "../api/presence.ts"
import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { infoOf, type Rig, within } from "./rig.ts"
import { newRoom, othersIn, Tab } from "./tab.ts"

const SPARE_MS = 2_000
const READER = "agent:reader"

/** A shown agent in a room where nobody else does anything: it sleeps with the agent on the screen. */
export async function sleeping(
  backstage: Backstage,
  step: Step,
  { isFull }: Rig,
) {
  const room = newRoom()
  // With the full time, the sweep wakes the room twice before the deadline. With the short, never.
  const ttlMs = isFull ? 150_000 : 20_000
  const ana = new Tab(backstage, "ana")
  try {
    const view = await ana.join(room)
    const isThere = () => othersIn(view).some(({ id }) => isAgent(id))
    const changes: boolean[] = []
    view.subscribe(() => {
      if (isThere() !== (changes.at(-1) ?? false)) changes.push(isThere())
    })
    const before = await infoOf(backstage, room)
    let deadline = 0

    await step(
      `the agent stays ${ttlMs / 1_000} s on the screen, and leaves on time`,
      async () => {
        const agent = { agent: READER, name: "Reader", by: ana.person }
        deadline = Date.now() + ttlMs
        await showAgent(backstage, {
          ...agent,
          room,
          ttlMs,
          presence: { at: "doc" },
        })
        await until(isThere, "the agent on the screen")
        // From here until it leaves, nobody talks to the room: a question would wake it.
        const gone = () => (isThere() ? 0 : Date.now())
        const patience = { ms: ttlMs + 30_000 }
        const goneAt = await until(gone, "the agent leaving", patience)
        expect(goneAt >= deadline, `it left ${deadline - goneAt} ms early`)
        return within("after the deadline, in ms", goneAt - deadline, SPARE_MS)
      },
    )

    await step("the room slept with the agent on the screen", async () => {
      const after = await infoOf(backstage, room)
      same(after.version, before.version, "a deploy midway makes it void")
      same(changes, [true, false], "what the screen showed of it")
      same(ana.drops(room), [], "the drops of whoever only watched")
      same(after.connections, 1, "the connections")
      expect(after.bootedAt > before.bootedAt, "the room never slept")
      const bornAt = after.bootedAt - deadline
      return `started again ${bornAt} ms after the deadline, only to take it out`
    })
  } finally {
    ana.leave()
  }
}
