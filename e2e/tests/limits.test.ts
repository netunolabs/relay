import assert from "node:assert/strict"
import { test } from "node:test"
import { limitsWith } from "../src/limits.ts"

test("stay from one deploy to the next, until they go back to the default", () => {
  const first = limitsWith({ docSyncMs: 5_000, maxAgeMs: 180_000 }, {})
  const second = limitsWith({ docSyncMs: null, conversationSyncMs: 100 }, first)
  assert.deepEqual(second, { maxAgeMs: 180_000, conversationSyncMs: 100 })
})
