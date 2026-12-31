import type { SavedMessage, TurnRequest } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import type { RoomLimits } from "../src/limits.ts"
import {
  AGENT,
  Agents,
  ConversationTab,
  savedOf,
  stateOf,
} from "./conversation-peer.ts"
import { type FakeApi, limit, mockApi, until, wait, wiki } from "./harness.ts"
import { holdLongTimers } from "./long-timers.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})

const ANA = "user:ana"

async function ask(change: Partial<RoomLimits> = {}) {
  const name = wiki()
  const ana = await ConversationTab.open(name, ANA)
  await limit(name, change)
  ana.ask("?", "q")
  return { name, ana }
}

// Escaped: a lone surrogate in the message of a failure crashes Vitest.
const endOf = ({ status, reason, parts }: Omit<SavedMessage, "id">) =>
  JSON.stringify({ status, reason, parts })

/** A body that says this and stays open, until the room hangs up. */
class Held {
  cancelled = false
  private readonly said: string[]

  constructor(...said: string[]) {
    this.said = said
  }

  answer(status: number): Response {
    const body = new ReadableStream<Uint8Array>({
      start: (out) => {
        for (const s of this.said) out.enqueue(new TextEncoder().encode(s))
      },
      cancel: () => {
        this.cancelled = true
      },
    })
    return new Response(body, { status })
  }
}

describe("an API that does not take a turn", () => {
  const X63 = "x".repeat(63)
  const NESTED = JSON.stringify({ code: "denied", detail: {} }, null, 2)
  const code = (value: unknown) => JSON.stringify({ code: value })

  test.each<[string, number, string | null, string]>([
    ["with a code", 403, code("denied"), "denied"],
    ["with the JSON over several lines", 403, `\n${NESTED}\n`, "denied"],
    ["with dirt in the code", 403, code("a\0b\ud83d"), "ab\ufffd"],
    ["with a code that is too long", 403, code(`${X63}😀`), `${X63}\ufffd`],
    ["without a body", 404, null, "http_404"],
    ["with a redirect", 307, "Redirecting", "http_307"],
    ["with a body that is not JSON", 429, "<h1>", "http_429"],
    ["with a body that is not an object", 400, "null", "http_400"],
    ["with a code that is not text", 409, code({}), "http_409"],
    ["with an empty code", 409, code("\0"), "http_409"],
  ])(
    "and refuses %s: the reason is short and clean",
    async (_, status, body, reason) => {
      agents.refuse = () => new Response(body, { status })
      const { name, ana } = await ask()
      const failed = endOf({ status: "failed", reason, parts: [] })
      expect((await ana.answered()).map(endOf)).toEqual([failed])
      await until(() => api.log(name).length === 2, "delivered")
      expect(endOf(savedOf(api.log(name)[1]))).toBe(failed)
    },
  )

  test("and refuses: it fails at once, without insisting", async () => {
    let tries = 0
    agents.refuse = () => {
      tries++
      return new Response("", { status: 429 })
    }
    const { ana } = await ask()
    const failed = { actor: AGENT, status: "failed", replyTo: "q", parts: [] }
    expect(await ana.answered()).toMatchObject([failed])
    await wait(1_200)
    expect(tries).toBe(1)
  })

  test("and refuses in pieces: the room reads to the end", async () => {
    agents.refuse = () => {
      const pieces = ['{\n"co', 'de":\n', '"denied"', "\n}"]
      const body = new ReadableStream<Uint8Array>({
        async pull(out) {
          await wait(20)
          const piece = pieces.shift()
          if (piece) out.enqueue(new TextEncoder().encode(piece))
          else out.close()
        },
      })
      return new Response(body, { status: 403 })
    }
    const { ana } = await ask()
    expect((await ana.answered())[0]?.reason).toBe("denied")
  })

  test("and refuses with an endless body: the room hangs up at the limit", async () => {
    const held = new Held('{"code":"denied","x":"', "y".repeat(10_000))
    agents.refuse = () => held.answer(403)
    const { ana } = await ask()
    expect((await ana.answered())[0]).toMatchObject({
      status: "failed",
      reason: "http_403",
    })
    expect(held.cancelled).toBe(true)
  })

  test("and refuses with a body that never finishes: the silence deadline applies", async () => {
    const held = new Held('{"code":')
    agents.refuse = () => held.answer(403)
    const { ana } = await ask({ turnQuietMs: 300 })
    expect((await ana.answered())[0]).toMatchObject({
      status: "interrupted",
      reason: "quiet",
    })
    await until(() => held.cancelled, "hung up")
  })

  test("and is down: the room hangs up on each try before the next", async () => {
    const tries: Held[] = []
    const open: number[] = []
    agents.refuse = () => {
      open.push(tries.filter((t) => !t.cancelled).length)
      const held = new Held("<html>")
      tries.push(held)
      return held.answer(503)
    }
    const { ana } = await ask()
    await ana.answered()
    expect(open).toEqual([0, 0, 0])
    expect(tries.map((t) => t.cancelled)).toEqual([true, true, true])
  })

  test("and only answers after the person stops it: the room hangs up, and nothing gets in", async () => {
    const held = new Held('{"type":"text","delta":"late"}\n')
    let [asked, free] = [false, false]
    api.on.set("turn", async () => {
      asked = true
      while (!free) await wait(5)
      return held.answer(200)
    })
    const { name, ana } = await ask()
    await until(() => asked && ana.answering.size, "asked")
    const [id = ""] = ana.answering.keys()
    ana.stop(id)
    const stopped = { status: "stopped", parts: [] }
    expect(await ana.answered()).toMatchObject([stopped])
    free = true
    await until(() => held.cancelled, "hung up")
    expect((await stateOf(name)).messages.at(-1)).toMatchObject(stopped)
  })

  test("and recovers in time: the room insists with the same request, and the answer goes out", async () => {
    const seen: TurnRequest[] = []
    agents.refuse = (request) => {
      seen.push(request)
      if (seen.length === 1) throw new Error("network")
      return seen.length === 2 ? new Response("", { status: 503 }) : null
    }
    const clock = holdLongTimers()
    // Less than the two waits together: the silence deadline starts over at each try.
    const { name, ana } = await ask({ turnQuietMs: 3_700 })
    // What arrives during the wait is for the next turn: in this one, the agent would answer twice.
    await until(() => clock.pauses.length === 1, "first try")
    ana.ask("and this?", "later")
    await ana.posted("later")
    await clock.pass(1_000, name)
    await until(() => clock.pauses.length === 2, "second try")
    await clock.pass(3_000, name)
    const speech = await agents.turn()
    speech.say("hi")
    speech.finish()
    expect((await ana.answered())[0]).toMatchObject({ status: "done" })
    expect(seen[1]).toEqual(seen[0])
    expect(seen[2]).toEqual(seen[0])
    expect((await agents.turn(1)).request.replyTo).toBe("later")
  })

  test.each<[string, () => Response, string]>([
    ["down", () => new Response("", { status: 503 }), "http_503"],
    [
      "without a network",
      () => {
        throw new Error("network")
      },
      "unreachable",
    ],
  ])("%s: the room gives up after three tries", async (_, refuse, reason) => {
    let tries = 0
    agents.refuse = () => {
      tries++
      return refuse()
    }
    const { ana } = await ask()
    expect(await ana.answered()).toMatchObject([{ status: "failed", reason }])
    expect(tries).toBe(3)
  })

  test("can be stopped in the middle of the wait", async () => {
    const clock = holdLongTimers()
    agents.refuse = () => new Response("", { status: 503 })
    const { name, ana } = await ask()
    await until(() => clock.pauses.length && ana.answering.size, "waits")
    const [id = ""] = ana.answering.keys()
    ana.stop(id)
    expect((await ana.answered())[0]?.status).toBe("stopped")
    agents.refuse = null
    await clock.pass(5_000, name)
    await wait(50)
    expect(agents.speeches).toEqual([])
  })
})
