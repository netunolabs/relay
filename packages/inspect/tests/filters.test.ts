import { describe, expect, it } from "vitest"

import type { CallRow, FrameRow, LogRow } from "../src/api/protocol.ts"
import { type Place, placeOf } from "../src/state/address.ts"
import {
  callMatches,
  FAILED,
  frameMatches,
  logMatches,
  tally,
} from "../src/timeline/filters.ts"

const at = (change: Partial<Place>): Place => ({ ...placeOf(""), ...change })

const frame: FrameRow = {
  ...{ n: 1, at: 0, line: "c1", room: "my-room", person: "user:ana" },
  ...{ name: "Ana Prado", way: "sent", type: "doc:edit", bytes: 9, wire: 15 },
  about: 'edit 3: writes "Hello"',
}
const call: CallRow = {
  ...{
    n: 1,
    at: 0,
    leg: "api",
    route: "sync",
    room: "my-room",
    method: "POST",
  },
  ...{ address: "localhost:3000/relay/sync", status: 200, failure: null },
  ...{ ms: 4, totalMs: 5, sentBytes: 1, receivedBytes: 1, provoked: null },
}
const log: LogRow = {
  ...{ n: 1, at: 0, level: "warn", ev: "outbox-retry", room: "my-room" },
  ...{ message: "status 503", fields: null },
}

describe("a frame", () => {
  it.each<Partial<Place>>([
    {},
    { room: "my-room" },
    { person: "user:ana" },
    { line: "c1" },
    { way: "sent" },
    { types: ["here", "doc:edit"] },
    { q: "  HELLO " },
    { q: "prado" },
  ])("passes with %j", (change) => {
    expect(frameMatches(at(change), frame)).toBe(true)
  })

  it.each<Partial<Place>>([
    { room: "other" },
    { person: "user:bruno" },
    { line: "c2" },
    { way: "received" },
    { types: ["here"] },
    { q: "bye" },
    { room: "my-room", person: "user:ana", types: ["doc:saved"] },
  ])("does not pass with %j", (change) => {
    expect(frameMatches(at(change), frame)).toBe(false)
  })

  it("is found by a word with an accent, in any case", () => {
    const coffee = { ...frame, about: 'edit 3: writes "Café"' }
    expect(frameMatches(at({ q: "  CAFÉ " }), coffee)).toBe(true)
    expect(frameMatches(at({ q: "  CAFÉ " }), frame)).toBe(false)
  })

  it("that does not say whose it is only passes without the person filter", () => {
    const nobody = { ...frame, person: null, name: null, room: null }
    expect(frameMatches(at({}), nobody)).toBe(true)
    expect(frameMatches(at({ person: "user:ana" }), nobody)).toBe(false)
  })
})

describe("the calls", () => {
  const failed = at({ level: FAILED })

  it("finds the failed ones, with an answer or without", () => {
    expect(callMatches(failed, call)).toBe(false)
    expect(callMatches(failed, { ...call, status: 503 })).toBe(true)
    const refused = { ...call, status: null, failure: "ECONNREFUSED" }
    expect(callMatches(failed, refused)).toBe(true)
  })

  it("does not count one that still waits as failed", () => {
    expect(callMatches(failed, { ...call, status: null })).toBe(false)
  })

  it("filters one outside the contract by who it was for", () => {
    const other = { ...call, route: "", leg: "nobody" as const }
    expect(callMatches(at({ types: ["nobody"] }), other)).toBe(true)
    expect(callMatches(at({ types: ["sync"] }), other)).toBe(false)
  })
})

describe("the logs", () => {
  it("filter by level, event and search", () => {
    expect(logMatches(at({ level: "warn", q: "503" }), log)).toBe(true)
    expect(logMatches(at({ level: "error" }), log)).toBe(false)
    expect(logMatches(at({ types: ["outbox-stopped"] }), log)).toBe(false)
  })

  it("give a name to what has no event, so that it can be filtered", () => {
    expect(logMatches(at({ types: ["text"] }), { ...log, ev: null })).toBe(true)
  })
})

it("counts each value, in order, and skips the missing ones", () => {
  const types = ["b", null, "a", "b"]
  expect(tally(types, (type) => type)).toEqual([
    { value: "a", count: 1 },
    { value: "b", count: 2 },
  ])
})
