import { once } from "node:events"
import { type TurnRequest, turnLineOf } from "@netunolabs/relay-contract"
import { afterEach, describe, expect, test, vi } from "vitest"
import { questionsOf, type RelayHandlers, type TurnLine } from "../src/index.ts"
import { ROOM } from "./fake-relay.ts"
import { answerOf, app, asRoom, relay } from "./peer.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const ASKED: TurnRequest = {
  ...{ room: ROOM, conversation: "chat", turn: "turn.1" },
  ...{ agent: "agent:writer", by: "user:ana", replyTo: "m1" },
  messages: [
    {
      ...{ id: "m1", seq: 1, actor: "user:ana", by: null },
      ...{ at: 1_800_000_000_000, status: "done" },
      parts: [{ type: "text", text: "hi" }],
    },
  ],
}

type Turn = NonNullable<RelayHandlers["turn"]>

const ask = async (turn: Turn, signal?: AbortSignal, body: object = ASKED) =>
  relay.handler(app({ turn }))(
    await asRoom("turn", {
      ...{ body: JSON.stringify(body) },
      ...(signal ? { signal } : {}),
    }),
  )

const HEARD: TurnLine = { type: "ping" }
const linesIn = (text: string) => text.trim().split("\n").map(turnLineOf)
const textOf = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
  new TextDecoder().decode((await reader.read()).value)
/** Reads what the agent says, past the `ping` that says it was heard. */
const readerOf = async ({ body }: Response) => {
  if (!body) throw new Error("no body")
  const reader = body.getReader()
  expect(linesIn(await textOf(reader))).toEqual([HEARD])
  return reader
}

const LINES: TurnLine[] = [
  { type: "ping" },
  { type: "text", delta: "good\nday 😀" },
  { type: "mark", cursor: "1" },
  { type: "data", id: "f1", name: "file", data: { size: 3 } },
  { type: "finish" },
]

describe("the answer of an agent", () => {
  test("goes out in lines that the room understands, with the request checked", async () => {
    const turn = vi.fn(async function* () {
      yield* LINES
    })
    const res = await ask(turn)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("application/x-ndjson")
    // A proxy that joined or compressed the answer would hold the first line.
    expect(res.headers.get("cache-control")).toContain("no-transform")
    expect(res.headers.get("x-accel-buffering")).toBe("no")
    expect(linesIn(await res.text())).toEqual([HEARD, ...LINES])
    expect(turn).toHaveBeenCalledExactlyOnceWith(ASKED, expect.any(AbortSignal))
  })

  test("knows every question, and the mark to go on from", async () => {
    const seen: unknown[] = []
    const turn: Turn = (request) => {
      seen.push([questionsOf(request), request.after])
      return { code: "lost" }
    }
    const answers = ["m1", "m2"]
    for (const body of [ASKED, { ...ASKED, answers }, { ...ASKED, after: "7" }])
      await ask(turn, undefined, body)
    expect(seen).toEqual([
      [["m1"], undefined],
      [answers, undefined],
      [["m1"], "7"],
    ])
  })

  test("goes out one line at a time, without waiting for the next", async () => {
    const { promise: more, resolve } = Promise.withResolvers<void>()
    const reader = await readerOf(
      await ask(async function* () {
        yield { type: "text", delta: "one " }
        await more
        yield { type: "text", delta: "two" }
      }),
    )
    expect(await textOf(reader)).toBe('{"type":"text","delta":"one "}\n')
    resolve()
    expect(await textOf(reader)).toBe('{"type":"text","delta":"two"}\n')
    expect((await reader.read()).done).toBe(true)
  })

  test("tells the room that it was heard before the first word", async () => {
    const { signal } = new AbortController()
    // biome-ignore lint/correctness/useYield: it is still thinking
    const res = await ask(async function* (_, cut) {
      await once(cut, "abort")
    }, signal)
    expect(res.status).toBe(200)
    await (await readerOf(res)).cancel()
  })

  test("sends nothing after the end, and what the agent opened gets closed", async () => {
    const steps: string[] = []
    const res = await ask(async function* (_, cut) {
      try {
        yield { type: "finish" }
        yield { type: "text", delta: "still here" }
      } finally {
        await Promise.resolve()
        steps.push(cut.aborted ? "cut" : "finished")
      }
    })
    expect(linesIn(await res.text())).toEqual([HEARD, { type: "finish" }])
    expect(steps).toEqual(["finished"])
  })

  test("is not cut when the room hangs up after the end", async () => {
    const connection = new AbortController()
    let cut: AbortSignal | undefined
    const { promise: saved, resolve: save } = Promise.withResolvers<void>()
    const reader = await readerOf(
      await ask(async function* (_, signal) {
        cut = signal
        try {
          yield { type: "finish" }
        } finally {
          await saved
        }
      }, connection.signal),
    )
    await textOf(reader)
    connection.abort()
    await reader.cancel()
    expect(cut?.aborted).toBe(false)
    save()
  })

  test("says so when the agent breaks, and the error goes to the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const broken = new Error("I broke")
    const res = await ask(async function* () {
      yield { type: "text", delta: "I started" }
      throw broken
    })
    expect(linesIn(await res.text())).toEqual([
      HEARD,
      { type: "text", delta: "I started" },
      { type: "error", code: "agent_failed" },
    ])
    expect(log).toHaveBeenCalledExactlyOnceWith(broken)
  })
})

describe("a room that hangs up midway", () => {
  /** Speaks once and waits, until someone cuts it. */
  function waiting() {
    const { promise: ended, resolve } = Promise.withResolvers<string>()
    const turn: Turn = async function* (_, signal) {
      try {
        yield { type: "text", delta: "Back soon" }
        await once(signal, "abort")
        signal.throwIfAborted()
      } finally {
        resolve(signal.aborted ? "cut" : "finished")
      }
    }
    return { turn, ended }
  }

  test("cuts the agent when it stops reading", async () => {
    const log = vi.spyOn(console, "error")
    const { turn, ended } = waiting()
    const reader = await readerOf(await ask(turn))
    await textOf(reader)
    await reader.cancel()
    expect(await ended).toBe("cut")
    expect(log).not.toHaveBeenCalled()
  })

  test("cuts it when the connection drops, even if nobody cancels the read", async () => {
    const log = vi.spyOn(console, "error")
    const connection = new AbortController()
    const { turn, ended } = waiting()
    const reader = await readerOf(await ask(turn, connection.signal))
    await textOf(reader)
    connection.abort()
    expect(await ended).toBe("cut")
    expect((await reader.read()).done).toBe(true)
    expect(log).not.toHaveBeenCalled()
  })

  test("does not wait for an agent that does not look at the signal", async () => {
    const { promise: never } = Promise.withResolvers<void>()
    const reader = await readerOf(
      await ask(async function* () {
        yield { type: "text", delta: "deaf" }
        await never
      }),
    )
    await textOf(reader)
    await reader.cancel()
  })

  test("gives the agent a signal that is already cut, if it hung up before", async () => {
    let cut: AbortSignal | undefined
    const turn: Turn = (_, signal) => {
      cut = signal
      return { code: "not_found" }
    }
    await ask(turn, AbortSignal.abort())
    expect(cut?.aborted).toBe(true)
  })
})

describe("a request that nobody will answer", () => {
  test("says the code, with a status that the room does not retry", async () => {
    for (const [code, status] of [
      ...([["not_found", 404]] as const),
      ...([["repeated", 409]] as const),
      ...([["no_credit", 409]] as const),
    ])
      expect(await answerOf(ask(() => ({ code })))).toEqual([status, { code }])
  })

  test("says the code from a generator too, as the last line", async () => {
    const code = "no_credit"
    // biome-ignore lint/correctness/useYield: it refuses before the first line
    const atOnce = await ask(async function* () {
      return { code }
    })
    expect(linesIn(await atOnce.text())).toEqual([
      HEARD,
      { type: "error", code },
    ])
    const connection = new AbortController()
    let cut: AbortSignal | undefined
    const midway = await ask(async function* (_, signal) {
      cut = signal
      yield { type: "text", delta: "let me see" }
      return { code }
    }, connection.signal)
    expect(linesIn(await midway.text())).toEqual([
      HEARD,
      { type: "text", delta: "let me see" },
      { type: "error", code },
    ])
    connection.abort()
    expect(cut?.aborted).toBe(false)
  })

  test("is not what a generator that returns something else means", async () => {
    for (const other of [undefined, null, "no_credit", { code: 1 }, [1]]) {
      // biome-ignore lint/correctness/useYield: it says nothing
      const res = await ask(async function* () {
        return other
      })
      expect(linesIn(await res.text())).toEqual([HEARD])
    }
  })

  test("with `unavailable`, makes the room try again", async () => {
    const code = "unavailable"
    expect(await answerOf(ask(() => ({ code })))).toEqual([503, { code }])
  })

  test("that is invalid, or that nothing handles, is refused", async () => {
    const turn = vi.fn()
    for (const change of [
      ...[{ conversation: "a b" }, { agent: "user:ana" }, { by: null }],
      ...[{ messages: [] }, { answers: [] }, { after: "" }],
    ]) {
      const res = ask(turn, undefined, { ...ASKED, ...change })
      expect(await answerOf(res)).toEqual([400, { code: "bad_request" }])
    }
    expect(turn).not.toHaveBeenCalled()
    const body = JSON.stringify(ASKED)
    const none = relay.handler(app())(await asRoom("turn", { body }))
    expect(await answerOf(none)).toEqual([404, { code: "not_found" }])
  })
})
