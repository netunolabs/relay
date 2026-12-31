import { setTimeout as sleep } from "node:timers/promises"
import type { Conversation } from "@netunolabs/relay-client"
import type { Backstage } from "../backstage.ts"
import { type Step, same } from "../steps.ts"
import { inTurns } from "../turns.ts"
import { until } from "../watch.ts"
import type { Rig } from "./rig.ts"
import { newRoom, Tab } from "./tab.ts"

const AT_ONCE = 20
const TABS_EACH = 3

/**
 * A room at its limit of people, with each connection writing in its own conversation. Returns
 * how many messages the API got, and since when.
 */
export async function full(backstage: Backstage, step: Step, { isFull }: Rig) {
  const room = newRoom()
  const size = isFull ? 300 : 45
  const posts = isFull ? 10 : 4
  const tabs = Array.from(
    { length: size },
    (_, i) => new Tab(backstage, `person-${Math.floor(i / TABS_EACH)}`),
  )
  const conversations: Conversation[] = []
  const from = Date.now()
  let rows = 0
  try {
    await step(
      `${size} connections, each in its own conversation`,
      async () => {
        await inTurns([...tabs.entries()], AT_ONCE, async ([i, tab]) => {
          await tab.join(room)
          conversations.push(await tab.open(room, `chat-${i}`))
        })
        const seen = (tab: Tab) =>
          tab
            .enter(room)
            .get()
            .people.flatMap((p) => p.connections).length
        const isAll = () => tabs.every((tab) => seen(tab) === size)
        await until(isAll, "everyone seeing everyone", { ms: 30_000 })
        return `${Math.ceil(size / TABS_EACH)} people`
      },
    )

    await step("the API gets every message, once each", async () => {
      const began = Date.now()
      for (let i = 0; i < posts; i++) {
        if (i) await sleep(3_000)
        for (const conversation of conversations)
          conversation.post({ text: `message ${i}` })
      }
      const written = Date.now()
      const isSent = () =>
        conversations.every(
          (conversation) => !conversation.get().outgoing.length,
        )
      await until(isSent, "the room accepting them all", { ms: 60_000 })
      const arrived = async () => {
        const all = await backstage.store.totals(room)
        rows = all.reduce((sum, one) => sum + one.rows, 0)
        return rows >= size * posts ? all : null
      }
      const patience = { ms: 120_000, every: 500 }
      const all = await until(arrived, "all of them in the API", patience)
      same(all.length, size, "the conversations in the API")
      const wrong = all.filter((t) => t.rows !== posts || t.last !== posts)
      same(wrong, [], "the conversations that did not arrive whole")
      const drops = tabs.flatMap((tab) => tab.drops(room))
      same(drops, [], "the drops")
      const [spent, late] = [written - began, Date.now() - written]
      return `${rows} messages in ${spent} ms, and all of them in the API ${late} ms later`
    })

    return { rows, from }
  } finally {
    for (const tab of tabs) tab.leave()
  }
}
