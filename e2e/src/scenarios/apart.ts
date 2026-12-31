import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { list } from "./conversation.ts"
import { delivered } from "./doc.ts"
import { newRoom, Tab } from "./tab.ts"

const WRITER = "agent:writer"

/** Runs last: it also checks what the other scenarios sent through the API. */
export async function apart(backstage: Backstage, step: Step) {
  const talks = backstage.mode === "embedded"
  const room = newRoom()
  const ana = new Tab(backstage, "ana")
  try {
    await step("the API only gets the tickets and the agents", async () => {
      await ana.join(room)
      if (talks) {
        const [doc, chat] = [await ana.write(room), await ana.open(room)]
        doc.type("this stays in the relay")
        chat.post({ text: "and this too", to: [WRITER] })
        await until(() => list(chat).length === 2, "the answer")
        await doc.saved()
        await delivered(backstage, room)
        const kept = async () =>
          (await backstage.store.messages(room, "chat")).length === 2
        await until(kept, "the kept conversation", { every: 100 })
      }
      const { routes } = await backstage.metrics(
        backstage.since,
        Date.now() + 10_000,
      )
      const want = talks ? ["ticket", "turn"] : ["ticket"]
      const asked = Object.keys(routes).sort()
      expect(asked.includes("ticket"), "the API measured nothing")
      const extra = asked.filter((route) => !want.includes(route))
      same(extra, [], "what else the room asked it for")
      return asked.join(", ")
    })
  } finally {
    ana.leave()
  }
}
