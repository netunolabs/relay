import { expect, it } from "vitest"

import { meaningOf } from "../../cli/src/inspect/frames/meaning.ts"
import { toneOf } from "../src/lists/frames.tsx"
import { frameAt } from "./stage.tsx"

const answer = (status: string, text: string, reason?: string) => {
  const parts = text ? [{ type: "text", text }] : []
  const message = { actor: "agent:max", parts, status, reason }
  const frame = JSON.stringify({ t: "message", conversation: "chat", message })
  const { type, about } = meaningOf(
    "text",
    Buffer.from(frame),
    true,
    "received",
  )
  return toneOf(frameAt(1, { type, about }))
}

it("a failed answer of an agent stands out, and one that someone stopped does not", () => {
  expect(answer("failed", "", "http_500")).toBe("warning")
  expect(answer("interrupted", "half")).toBe("warning")
  expect(answer("stopped", "half")).toBeUndefined()
  expect(answer("done", "it did not answer")).toBeUndefined()
})

it("a connection that dropped without a close is a problem", () => {
  expect(toneOf(frameAt(1, { type: "ws:lost" }))).toBe("danger")
})
