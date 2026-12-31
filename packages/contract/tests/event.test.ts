import { describe, expect, test } from "vitest"
import { eventOf, MAX_EVENT_CHARS } from "../src/index.ts"

const EVENT = { type: "changed", keys: [["w", "acme", "kb"]] }

describe("an event", () => {
  test("comes back with only what happened, and who it is for", () => {
    const frame = { t: "event", event: EVENT, from: "s1", id: "x" }
    expect(eventOf(frame)).toEqual({ event: EVENT })
    expect(eventOf({ ...frame, to: undefined })).toEqual({ event: EVENT })
    const to = ["user:ana", "agent:a", "session:s1", "*"]
    expect(eventOf({ ...frame, to })).toEqual({ event: EVENT, to })
  })

  test("is any value that JSON can write, and the relay does not look inside", () => {
    for (const event of [null, false, 0, "", "hi", [], {}, [1, { a: null }]])
      expect(eventOf({ event }), JSON.stringify(event)).toEqual({ event })
  })

  test("is refused when nothing happened", () => {
    for (const body of [{}, { event: undefined }, { to: ["*"] }, { keys: [] }])
      expect(eventOf(body), JSON.stringify(body)).toBeNull()
  })

  test("fits in eight thousand characters of JSON, with the quotes and the backslashes", () => {
    const wide = (n: number) => ({ event: "x".repeat(n - 2) })
    expect(eventOf(wide(MAX_EVENT_CHARS))).toEqual(wide(8_000))
    expect(eventOf(wide(MAX_EVENT_CHARS + 1))).toBeNull()
    expect(eventOf({ event: '"'.repeat(3_999) })).not.toBeNull()
    expect(eventOf({ event: '"'.repeat(4_000) })).toBeNull()
  })

  test("that JSON cannot write, or too deep, is refused without crashing whoever reads it", () => {
    const deep = (n: number) =>
      JSON.parse(`${'{"0":'.repeat(n)}1${"}".repeat(n)}`)
    for (const n of [2_000, 10_000, 100_000])
      expect(eventOf({ event: deep(n) }), `${n}`).toBeNull()
    const loop: { self?: unknown } = {}
    loop.self = loop
    for (const event of [loop, () => 1, Symbol("x"), 1n])
      expect(eventOf({ event })).toBeNull()
  })

  test("goes to up to 100 names, which do not count in its size", () => {
    const event = "x".repeat(MAX_EVENT_CHARS - 2)
    const filled = (n: number) => Array<string>(n).fill("user:a")
    const full = { event, to: filled(100) }
    expect(eventOf(full)).toEqual(full)
    expect(eventOf({ event, to: filled(101) })).toBeNull()
  })

  test("for nobody, or for someone without a valid name, is refused whole", () => {
    for (const to of [
      ...[[], "user:ana", null, false, {}, { length: 1, 0: "*" }],
      ...[["ana"], ["user:ana", 7], ["user:*"], ["user:ana", ""]],
      ...[
        ["system:realtime"],
        ["conversation:general"],
        [["user:ana"]],
        [null],
      ],
    ])
      expect(eventOf({ event: EVENT, to }), JSON.stringify(to)).toBeNull()
  })
})
