import { describe, expect, test } from "vitest"
import { Close, type CloseCode, closeOf } from "../src/index.ts"

describe("the reason for a close", () => {
  const known: [number, CloseCode][] = [
    [4400, "bad_message"],
    [4401, "bad_ticket"],
    [4403, "kicked"],
    [4405, "forbidden"],
    [4408, "stale"],
    [4413, "too_big"],
    [4426, "outdated"],
    [4429, "limited"],
    [4500, "misconfigured"],
    [4503, "unavailable"],
  ]

  // A published client knows these numbers: changing one changes what it does on a drop.
  test("has a single number, and comes back by name", () => {
    for (const [code, name] of known) {
      expect(Close[name], name).toBe(code)
      expect(closeOf(code), String(code)).toBe(name)
    }
    expect(Object.keys(Close)).toHaveLength(known.length)
  })

  test("is in the range that the browser lets an app use", () => {
    for (const code of Object.values(Close)) {
      expect(code).toBeGreaterThanOrEqual(4000)
      expect(code).toBeLessThanOrEqual(4999)
    }
  })

  test("that is not the relay's has no name", () => {
    for (const code of [
      ...[0, 401, 1000, 1001, 1003, 1005, 1006, 1011, 1012, 1015],
      ...[4000, 4404, 4409, 4999, -4401, 4401.5, Number.NaN],
    ])
      expect(closeOf(code), String(code)).toBeNull()
  })
})
