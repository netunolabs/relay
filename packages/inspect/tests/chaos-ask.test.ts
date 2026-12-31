import { expect, it } from "vitest"

import { leftOf } from "../src/chaos/active.tsx"
import {
  apiAsk,
  cutAsk,
  freezeAsk,
  latencyAsk,
  targetOf,
} from "../src/chaos/ask.ts"

it("aims at the tab, if there is one, or at the whole room", () => {
  expect(targetOf({ room: "my-room", line: "c1" })).toEqual({ line: "c1" })
  expect(targetOf({ room: "my-room", line: null })).toEqual({ room: "my-room" })
})

it("aims at nobody without a room: with no target, the request would hit every room", () => {
  expect(targetOf({ room: null, line: null })).toBeNull()
})

it("sends a time limit only when there is one", () => {
  expect(freezeAsk({ line: "c1" }, 30_000)).toEqual({
    ...{ do: "freeze", line: "c1", for: 30_000 },
  })
  expect(freezeAsk({ line: "c1" }, null)).not.toHaveProperty("for")
})

it("cuts once, or keeps the tab out until the time limit ends", () => {
  expect(cutAsk({ line: "c1" }, null)).toEqual({ do: "cut", line: "c1" })
  expect(cutAsk({ room: "my-room" }, 10_000)).toHaveProperty("for", 10_000)
})

it("delays with jitter", () => {
  expect(latencyAsk({ room: "my-room" }, 300, null)).toEqual({
    ...{ do: "latency", room: "my-room", ms: 300, jitter: 100 },
  })
})

it("each way the API fails carries only its own fields", () => {
  const form = { route: "sync", status: 503, ms: 3_000 } as const
  const base = { do: "api", route: "sync", for: 10_000 }
  expect(apiAsk({ ...form, how: "status" }, 10_000)).toEqual({
    ...{ ...base, how: "status", status: 503 },
  })
  expect(apiAsk({ ...form, how: "slow" }, 10_000)).toEqual({
    ...{ ...base, how: "slow", ms: 3_000 },
  })
  expect(apiAsk({ ...form, how: "lost" }, 10_000)).toEqual({
    ...{ ...base, how: "lost" },
  })
})

it.each([
  [10_400, "for 10 s more"],
  [900, "ending"],
  [-50, "ending"],
  [null, "until someone clears it"],
])("with %s ms left, the fault says %s", (ms, text) => {
  const until = ms === null ? null : 5_000 + ms
  expect(leftOf({ until }, 5_000)).toBe(text)
})
