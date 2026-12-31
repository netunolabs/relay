import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Kept } from "../../src/upstream/kept.ts"
import { AGENT, Agents, ConversationTab, text } from "../conversation-peer.ts"
import {
  type FakeApi,
  mockApi,
  reconfigure,
  room,
  testRoom,
} from "../harness.ts"
import { delivered, keptOf } from "./shelf.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})
afterEach(() => {
  vi.restoreAllMocks()
})

const ANA = "user:ana"

describe("an agent's turn", () => {
  test("goes signed to AGENT_URL, and the answer stays in the archive", async () => {
    const name = room()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("count", "q")
    const speech = await agents.turn()
    expect(speech.request).toMatchObject({
      ...{ room: name, agent: AGENT, by: ANA, replyTo: "q" },
    })
    speech.say("one")
    speech.finish()
    expect(await ana.answered()).toMatchObject([
      { status: "done", parts: text("one") },
    ])
    await delivered(name)
    expect((await keptOf(name)).last).toBe(2)
    expect([api.asked, api.batches]).toEqual([[], []])
  })

  test.each([room, testRoom])(
    "without the URL, fails at once with the reason, without insisting",
    async (born) => {
      const name = born()
      const ana = await ConversationTab.open(name, ANA)
      await reconfigure(name, { AGENT_URL: undefined })
      const tries = vi.spyOn(Kept.prototype, "turn")
      ana.ask("count", "q")
      expect(await ana.answered()).toMatchObject([
        { actor: AGENT, status: "failed", reason: "disabled", replyTo: "q" },
      ])
      expect(tries).toHaveBeenCalledOnce()
      expect(agents.speeches).toEqual([])
    },
  )

  test("an agent that is down is not one that is off: the room insists", async () => {
    const name = room()
    const ana = await ConversationTab.open(name, ANA)
    let tries = 0
    agents.refuse = () =>
      ++tries === 1 ? new Response("", { status: 503 }) : null
    ana.ask("count", "q")
    const speech = await agents.turn()
    speech.say("I am back")
    speech.finish()
    expect(await ana.answered()).toMatchObject([{ status: "done" }])
    expect(tries).toBe(2)
  })
})
