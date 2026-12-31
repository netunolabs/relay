import {
  DOC,
  type SyncBatch,
  type TurnRequest,
} from "@netunolabs/relay-contract"
import { afterEach, describe, expect, test, vi } from "vitest"
import { UpstreamError } from "../src/upstream/index.ts"
import { Remote } from "../src/upstream/remote.ts"

const TURN: TurnRequest = {
  ...{ room: "wiki:1", conversation: "chat", turn: "t1", messages: [] },
  ...{ agent: "agent:bot", by: "user:ana", replyTo: "m1" },
}

const real = globalThis.fetch
afterEach(() => {
  vi.useRealTimers()
  globalThis.fetch = real
})

const remote = new Remote("wiki:1", "https://api.test/relay", "secret")
const EMPTY = { last: 0, snapshot: null, entries: [], clients: [] }
const BATCH: SyncBatch = {
  ...{ room: "wiki:1", from: 1, to: 2, entries: [] },
  block: DOC,
}
const SNAPSHOT = {
  ...{ room: "wiki:1", upto: 2, data: "", editor: 0, text: {} },
  version: false,
}

function answering(status: number, body: string | object) {
  const seen = vi.fn(async (_url: string, _init: RequestInit) =>
    typeof body === "string"
      ? new Response(body, { status })
      : Response.json(body, { status }),
  )
  globalThis.fetch = seen as unknown as typeof fetch
  return seen
}

const failureOf = async (asked: Promise<unknown>) => {
  const { outcome, reason } = UpstreamError.of(await asked.catch((e) => e))
  return { outcome, reason }
}

test("an API that does not answer is dropped in 15 s, and the answer clears the deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const hung = vi.fn(
    (_: string, { signal }: { signal: AbortSignal }) =>
      new Promise<Response>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason))
      }),
  )
  globalThis.fetch = hung as unknown as typeof fetch
  const outcome = failureOf(remote.state(DOC))
  while (!hung.mock.calls.length) await scheduler.wait(1)
  vi.advanceTimersByTime(14_999)
  expect(hung.mock.calls[0]?.[1].signal.aborted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(await outcome).toEqual({
    ...{ outcome: "unreachable", reason: "Error: timeout" },
  })
  answering(200, EMPTY)
  expect(await remote.state(DOC)).toEqual(EMPTY)
  expect(vi.getTimerCount()).toBe(0)
})

describe("the URL of each request", () => {
  test("is relative to where the handler is, and that of the state says the room and the block", async () => {
    const seen = answering(200, EMPTY)
    await new Remote("wiki:a", "https://api.test/relay", "s").state(
      "conversation:x",
    )
    expect(seen.mock.calls[0]?.[0]).toBe(
      "https://api.test/relay/rooms/wiki%3Aa/state?block=conversation%3Ax",
    )
    answering(200, { outcome: "stored" })
    expect(await remote.snapshot(SNAPSHOT)).toEqual({ outcome: "stored" })
  })
})

test("no request follows a redirect, and the reason says so", async () => {
  const seen = answering(307, "Redirecting")
  const reason = "307: the relay does not follow redirects"
  expect(await failureOf(remote.state(DOC))).toEqual({
    ...{ outcome: 307, reason: `state ${reason}` },
  })
  for (const asked of [remote.sync(BATCH), remote.snapshot(SNAPSHOT)])
    expect(await failureOf(asked)).toEqual({
      ...{ outcome: 307, reason: `status ${reason}` },
    })
  const { status } = await remote.turn(TURN, new AbortController().signal)
  expect(status).toBe(307)
  const followed = seen.mock.calls.map(([, { redirect }]) => redirect)
  expect(followed).toEqual(Array(4).fill("manual"))
})

describe("what does not work as an answer", () => {
  test("only a 404 with the code says that the block does not exist", async () => {
    answering(404, { code: "not_found" })
    expect(await remote.state(DOC)).toBeNull()
    for (const body of ["nothing here", "null", { code: "other" }]) {
      answering(404, body)
      expect(await failureOf(remote.state(DOC))).toEqual({
        ...{ outcome: 404, reason: "state 404" },
      })
    }
  })

  test("a batch kept halfway does not count", async () => {
    answering(200, { outcome: "stored", last: 1 })
    expect(await failureOf(remote.sync(BATCH))).toEqual({
      ...{ outcome: 200, reason: "status 200" },
    })
    answering(200, { outcome: "gap", last: 1 })
    expect(await remote.sync(BATCH)).toEqual({ outcome: "gap", last: 1 })
  })

  test("the reason does not quote the body, which may have what someone wrote", async () => {
    answering(503, { message: "I refused: secret" })
    for (const asked of [remote.sync(BATCH), remote.snapshot(SNAPSHOT)])
      expect(await failureOf(asked)).toEqual({
        ...{ outcome: 503, reason: "status 503" },
      })
  })
})
