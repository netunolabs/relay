import { once } from "node:events"
import { setImmediate } from "node:timers/promises"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { RelayHandlers } from "../src/index.ts"
import { memoryStore } from "../src/memory.ts"
import { checkApi } from "../src/testing/index.ts"
import { ABOUT, optionsOf, rulesOf, testAgent, wholeApi } from "./test-agent.ts"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type Agent = Pick<ReturnType<typeof testAgent>, "turn" | "isWorking"> &
  Partial<ReturnType<typeof testAgent>>

const failedOf = async (
  { turn, ...hooks }: Agent,
  app: RelayHandlers = memoryStore(),
) => {
  const about = { ...ABOUT, ...hooks }
  const options = optionsOf({ ...app, turn }, { turn: about })
  return [...(await rulesOf(options, "failed"))]
}

/** The rules of an API that only has this agent. */
const alone = async (
  { turn, ...hooks }: Agent,
  outcome: "failed" | "skipped",
) => {
  const about = { ...ABOUT, ...hooks }
  const options = optionsOf({ turn }, { mode: "embedded", turn: about })
  return [...(await rulesOf(options, outcome))]
}

// Together: each one waits seconds for something that does not come.
describe.concurrent("the check of the turn", () => {
  test("finds an agent that does not hear the cut and keeps working", async () => {
    const never = new AbortController()
    const failed = await failedOf(testAgent({ stopOf: () => never.signal }))
    expect(failed).toEqual([["turn-cut", "5 s later, it is still working"]])
  }, 30_000)

  test("with a mark, wants the agent to stop on the message of the turn, in `sync`", async () => {
    const store = memoryStore()
    const { app, about } = wholeApi(store)
    const { turn } = app
    const deaf = optionsOf({ ...store, turn }, { turn: about })
    expect([...(await rulesOf(deaf, "failed"))]).toEqual([
      ["turn-cut", expect.any(String)],
    ])
    // In `embedded`, the room does not send the message: nothing proves that the API got it wrong.
    const results = await checkApi(
      optionsOf({ turn }, { mode: "embedded", turn: about }),
    )
    const but = results.filter(({ outcome }) => outcome !== "ok")
    expect(but.map(({ name, outcome, why }) => [name, outcome, why])).toEqual([
      ["turn-cut", "skipped", expect.stringContaining("mark")],
    ])
  }, 30_000)

  test("finds an agent that starts again on a repeated request", async () => {
    const habits = { isForgetful: true }
    const twice = "the agent started 2 times, not once"
    const unmarked = await alone(testAgent(habits), "failed")
    expect(unmarked).toEqual([["turn-repeated", twice]])
    const marked = testAgent({ ...habits, hasMarks: true })
    expect(await alone(marked, "failed")).toEqual([
      ["turn-repeated", twice],
      ["turn-after", twice],
    ])
  }, 30_000)

  test("finds an API that sends marks and does not go on after a drop", async () => {
    const agent = testAgent({ hasMarks: true })
    const turn: Agent["turn"] = (request, signal) =>
      request.after === undefined
        ? agent.turn(request, signal)
        : { code: "lost" }
    expect(await alone({ ...agent, turn }, "failed")).toEqual([
      ["turn-after", expect.stringContaining("lost")],
    ])
  }, 30_000)

  test("without a mark or `starts`, says why it cannot tell", async () => {
    const { starts, ...agent } = testAgent()
    expect(await alone(agent, "skipped")).toEqual([
      ["turn-repeated", expect.stringContaining("`starts`")],
      ["turn-after", expect.stringContaining("`starts`")],
    ])
    expect(await alone({ ...agent, starts }, "skipped")).toEqual([
      ["turn-after", expect.stringContaining("no `mark`")],
    ])
  }, 30_000)

  test("finds an agent that breaks, or that does not finish", async () => {
    const isWorking = () => false
    vi.spyOn(console, "error").mockReturnValue()
    const breaks: Agent["turn"] = async function* () {
      yield { type: "text", delta: "hi" }
      throw new Error("the model key expired")
    }
    expect(await failedOf({ turn: breaks, isWorking })).toEqual([
      ["turn-end", "the agent ended with the error `agent_failed`"],
    ])
    const stops: Agent["turn"] = async function* () {
      yield { type: "text", delta: "hi" }
    }
    expect(await failedOf({ turn: stops, isWorking })).toEqual([
      ["turn-end", expect.stringContaining("without a `finish`")],
    ])
  }, 30_000)

  test("finds an API that opens the answer only when the agent speaks", async () => {
    const { turn, isWorking } = testAgent()
    const { fetch } = optionsOf({ turn })
    const options = {
      ...optionsOf(
        { turn },
        { mode: "embedded", turn: { ...ABOUT, isWorking } },
      ),
      fetch: async (request: Request) => {
        const isTurn =
          request.headers.get("x-realtime-protocol") === "realtime.v1"
        const answer = await (fetch?.(request) as Promise<Response>)
        if (!isTurn || answer.status !== 200) return answer
        // Until the check hangs up.
        await once(request.signal, "abort")
        return answer
      },
    }
    const failed = await rulesOf(options, "failed")
    expect(failed.get("turn-first-line")).toContain("in 2 s")
  }, 30_000)

  test("finds an API that starts with the words of the agent", async () => {
    const lines = ['{"type":"text","delta":"hi"}', '{"type":"finish"}']
    const options = optionsOf(
      { turn: testAgent().turn },
      { mode: "embedded", turn: ABOUT },
    )
    const { fetch } = options
    const failed = await rulesOf(
      {
        ...options,
        fetch: async (request) => {
          const answer = await (fetch?.(request) as Promise<Response>)
          return answer.ok ? new Response(lines.join("\n")) : answer
        },
      },
      "failed",
    )
    expect([...failed.keys()]).toEqual(["turn-first-line"])
  })
})

test("an agent that sends only `ping` does not hold up the check", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const isWorking = () => false
  const turn: Agent["turn"] = async function* (_request, signal) {
    while (!signal.aborted) {
      yield { type: "ping" }
      vi.setSystemTime(Date.now() + 40_000)
      yield { type: "text", delta: "." }
    }
  }
  expect(await failedOf({ turn, isWorking })).toEqual([
    ["turn-end", expect.stringContaining("after 2 min")],
  ])
})

/** It never speaks, and each `ping` takes 40 s of the clock. */
const onlyPings: Agent["turn"] = async function* (_request, signal) {
  while (!signal.aborted) {
    yield { type: "ping" }
    vi.setSystemTime(Date.now() + 40_000)
    await setImmediate()
  }
}

test("nor does one that is alive and never speaks", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const isWorking = () => true
  const mute = expect.stringContaining("after 2 min, the agent has not spoken")
  const agent = { turn: onlyPings, isWorking, starts: () => 0 }
  expect(await alone(agent, "failed")).toEqual([
    ["turn-end", expect.stringContaining("after 2 min")],
    ...["turn-repeated", "turn-after", "turn-cut"].map((name) => [name, mute]),
  ])
})

test("finds a repeated request that is left waiting for the first one", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const agent = testAgent()
  const turn: Agent["turn"] = (request, signal) =>
    (agent.starts(request.turn) ? onlyPings : agent.turn)(request, signal)
  expect(await alone({ ...agent, turn }, "failed")).toEqual([
    ["turn-repeated", expect.stringContaining("the second request")],
  ])
})

test("does not blame the API for the time in which the check itself was stopped", async () => {
  const options = optionsOf(
    { turn: testAgent().turn },
    { mode: "embedded", turn: ABOUT },
  )
  let hasStopped = false
  const fetch = async (request: Request) => {
    const answer = await (options.fetch?.(request) as Promise<Response>)
    if (answer.ok && !hasStopped) {
      hasStopped = true
      const end = performance.now() + 2_100
      while (performance.now() < end);
      // The timers that are late go first.
      await new Promise((done) => setTimeout(done, 1))
    }
    return answer
  }
  expect([...(await rulesOf({ ...options, fetch }, "failed"))]).toEqual([])
  expect(hasStopped).toBe(true)
})
