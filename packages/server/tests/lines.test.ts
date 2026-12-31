import {
  TURN_QUIET_MS,
  type TurnLine,
  turnLineOf,
} from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { linesOf, PING_MS } from "../src/lines.ts"

/** An agent that says only what the test tells it to, when it is told. */
function puppet() {
  let next = Promise.withResolvers<TurnLine | null>()
  const left = vi.fn()
  async function* talk() {
    try {
      for (;;) {
        const line = await next.promise
        next = Promise.withResolvers()
        if (!line) return
        yield line
      }
    } finally {
      left()
    }
  }
  return {
    ...{ lines: talk(), left },
    say: (line: TurnLine | null) => next.resolve(line),
    fail: (e: Error) => next.reject(e),
  }
}

/** An open answer, with everything that already came out of it. */
function opened() {
  const agent = puppet()
  const cut = new AbortController()
  const reader = linesOf(agent.lines, cut, () => {}).getReader()
  const heard: string[] = []
  const done = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      heard.push(turnLineOf(new TextDecoder().decode(value))?.type ?? "?")
    }
  })()
  return { ...agent, cut, reader, heard, done }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("a silent agent", () => {
  test("has a `ping` right at the start, and one every 15 s", async () => {
    const { heard } = opened()
    await pass(0)
    expect(heard).toEqual(["ping"])
    await pass(PING_MS - 1)
    expect(heard).toEqual(["ping"])
    await pass(1)
    expect(heard).toEqual(["ping", "ping"])
    await pass(2 * PING_MS)
    expect(heard).toHaveLength(4)
  })

  test("has its silence counted from the last line, and loses nothing it says", async () => {
    const { heard, say } = opened()
    await pass(PING_MS - 1_000)
    say({ type: "text", delta: "hi" })
    await pass(PING_MS - 1)
    expect(heard).toEqual(["ping", "text"])
    await pass(1)
    expect(heard).toEqual(["ping", "text", "ping"])
    say({ type: "finish" })
    await pass(0)
    expect(heard).toEqual(["ping", "text", "ping", "finish"])
  })
})

describe("no timer is left", () => {
  test("after the end", async () => {
    const { heard, say, done, left } = opened()
    await pass(0)
    expect(vi.getTimerCount()).toBe(1)
    say({ type: "finish" })
    await pass(0)
    await done
    expect(vi.getTimerCount()).toBe(0)
    expect(left).toHaveBeenCalledOnce()
    await pass(10 * PING_MS)
    expect(heard).toEqual(["ping", "finish"])
  })

  test("after an agent that stops speaking without an end", async () => {
    const { heard, say, done } = opened()
    await pass(0)
    say(null)
    await done
    expect(vi.getTimerCount()).toBe(0)
    expect(heard).toEqual(["ping"])
  })

  test("after an error", async () => {
    vi.spyOn(console, "error").mockReturnValue()
    const { heard, fail, done } = opened()
    await pass(0)
    fail(new Error("I broke"))
    await done
    expect(vi.getTimerCount()).toBe(0)
    expect(heard).toEqual(["ping", "error"])
  })

  test("after a cut, even with the agent still silent", async () => {
    const { heard, cut, done } = opened()
    await pass(0)
    cut.abort()
    await done
    expect(vi.getTimerCount()).toBe(0)
    expect(heard).toEqual(["ping"])
  })

  test("when the room stops reading, and the agent is cut", async () => {
    const { cut, reader, done } = opened()
    await pass(PING_MS)
    await reader.cancel()
    await done
    await pass(0)
    expect(cut.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  test("nor a listener for the cut, however many lines the agent says", async () => {
    const { say, cut } = opened()
    const add = vi.spyOn(cut.signal, "addEventListener")
    const remove = vi.spyOn(cut.signal, "removeEventListener")
    for (let i = 0; i < 5; i++) {
      say({ type: "text", delta: "." })
      await pass(0)
    }
    expect(add.mock.calls.length).toBeGreaterThan(3)
    // Only the one that still waits for the next line.
    expect(add.mock.calls.length - remove.mock.calls.length).toBeLessThan(2)
  })
})

test("one lost `ping` is not enough for the room to think that the agent went silent", () => {
  expect(PING_MS).toBeLessThanOrEqual(TURN_QUIET_MS / 2)
})
