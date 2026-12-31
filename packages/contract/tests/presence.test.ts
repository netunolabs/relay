import { afterEach, describe, expect, test, vi } from "vitest"
import {
  CLOCK_SKEW_MS,
  isPresence,
  MAX_STATE_CHARS,
  presenceOf,
} from "../src/index.ts"

const T = 1_800_000_000_000

afterEach(() => {
  vi.useRealTimers()
})

const good = {
  ...{ actor: "agent:writer", by: "user:ana", name: "Writer" },
  ...{ iat: T, ttlMs: 30_000 },
}
const read = (change: object) => {
  vi.useFakeTimers({ now: T, toFake: ["Date"] })
  return presenceOf({ ...good, ...change })
}

describe("an agent that the API shows", () => {
  test("comes back with only its own fields, and what it did not say does not appear", () => {
    expect(read({ extra: 1, id: "x" })).toEqual(good)
    const all = {
      level: "read",
      presence: { status: "reading" },
      typing: "chat",
    }
    expect(read(all)).toEqual({ ...good, ...all })
    expect(read({ typing: null, presence: {} })).toEqual({
      ...{ ...good, typing: null, presence: {} },
    })
    const unsaid = { level: undefined, presence: undefined, typing: undefined }
    expect(Object.keys(read(unsaid) ?? {})).toEqual(Object.keys(good))
  })

  test("stays for 30 s if nobody says how long, and from 1 s to one hour", () => {
    expect(read({ ttlMs: undefined })).toEqual(good)
    for (const ttlMs of [0, 1_000, 3_600_000])
      expect(read({ ttlMs })?.ttlMs).toBe(ttlMs)
    for (const ttlMs of [
      ...[
        1,
        30,
        999,
        -1,
        3_600_001,
        1_000.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ],
      ...["30000", null, true, [30_000]],
    ])
      expect(read({ ttlMs }), String(ttlMs)).toBeNull()
  })

  test("is always an agent, acting for a person", () => {
    for (const who of [
      ...[{ by: undefined }, { by: null }, { by: "agent:other" }, { by: "*" }],
      ...[{ actor: "user:ana" }, { actor: "user:ana", by: undefined }],
      ...[{ actor: "system:realtime" }, { actor: "*" }, { actor: undefined }],
      ...[{ actor: ["agent:writer"] }],
    ])
      expect(read(who), JSON.stringify(who)).toBeNull()
  })

  test("has the time the permission was read, in ms, with little slack", () => {
    expect(read({ iat: T + CLOCK_SKEW_MS })).not.toBeNull()
    for (const iat of [
      ...[T + CLOCK_SKEW_MS + 1, T / 1000, 0, -T, T + 0.5],
      ...[String(T), null, undefined, Number.NaN],
    ])
      expect(read({ iat }), String(iat)).toBeNull()
  })

  test("with a field out of format, is refused", () => {
    expect(read({ name: "x".repeat(200) })).not.toBeNull()
    for (const change of [
      ...[{ name: "x".repeat(201) }, { name: undefined }, { name: 7 }],
      ...[{ level: "admin" }, { level: null }, { level: "" }],
      ...[{ typing: "" }, { typing: "a b" }, { typing: 1 }],
      ...[
        { presence: null },
        { presence: [] },
        { presence: "reading" },
        { presence: 7 },
      ],
    ])
      expect(read(change), JSON.stringify(change).slice(0, 80)).toBeNull()
    expect(presenceOf({})).toBeNull()
  })
})

test("presence is an object of up to four thousand characters of JSON", () => {
  const wide = (n: number) => ({ a: "x".repeat(n - 8) })
  expect(isPresence({})).toBe(true)
  expect(isPresence(wide(MAX_STATE_CHARS))).toBe(true)
  expect(isPresence(wide(MAX_STATE_CHARS + 1))).toBe(false)
  const loop: { self?: unknown } = {}
  loop.self = loop
  const deep = `${'{"0":'.repeat(10_000)}1${"}".repeat(10_000)}`
  for (const v of [loop, JSON.parse(deep), [], null, "x", undefined])
    expect(isPresence(v)).toBe(false)
})
