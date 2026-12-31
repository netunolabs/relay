import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type BlockState,
  judge,
  type LogEntry,
  type SyncBatch,
  snapshotAnswerOf,
  snapshotOf,
  stateOf,
} from "../src/index.ts"

const T = 1_800_000_000_000

beforeEach(() => {
  vi.useFakeTimers({ now: T, toFake: ["Date"] })
})
afterEach(() => {
  vi.useRealTimers()
})

const row = (seq: number, change: Partial<LogEntry> = {}): LogEntry => ({
  ...{ seq, kind: "message", actor: "user:ana", by: null },
  ...{ at: T + seq, binds: null, data: "e30=" },
  ...change,
})
const rows = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => row(from + i))

describe("what the API answers to a batch", () => {
  const batch = (
    from: number,
    to: number,
    entries = rows(from, to),
  ): SyncBatch => ({
    ...{ room: "wiki:acme:42", block: "conversation:general", from, to },
    entries,
  })
  const saved = new Map(rows(1, 5).map((e) => [e.seq, e]))
  const answer = (from: number, to: number, entries?: LogEntry[]) =>
    judge(batch(from, to, entries), 5, (seq) => saved.get(seq))

  test("is `stored` in order, and also when repeated, whole or in part", () => {
    expect(answer(6, 8)).toEqual({ outcome: "stored", last: 8 })
    expect(answer(4, 8)).toEqual({ outcome: "stored", last: 8 })
    expect(answer(2, 3)).toEqual({ outcome: "stored", last: 5 })
    expect(answer(1, 5)).toEqual({ outcome: "stored", last: 5 })
    expect(judge(batch(1, 1), 0, () => undefined)).toEqual({
      ...{ outcome: "stored", last: 1 },
    })
  })

  test("says where the room must go back to, when there is a gap before it", () => {
    expect(answer(7, 9)).toEqual({ outcome: "gap", last: 5 })
    expect(judge(batch(2, 2), 0, () => undefined)).toEqual({
      ...{ outcome: "gap", last: 0 },
    })
  })

  test("keeps nothing, not even what is new, when a number has another entry", () => {
    for (const other of [{ at: T }, { actor: "user:bruno" }]) {
      const entries = [row(4), row(5, other), row(6)]
      expect(answer(4, 6, entries)).toEqual({ outcome: "diverged", last: 5 })
    }
  })

  test("does not compare entries the API let go of, or does not have yet", () => {
    const seen: number[] = []
    const known = (seq: number) => {
      seen.push(seq)
      return undefined
    }
    expect(judge(batch(4, 7), 5, known)).toEqual({ outcome: "stored", last: 7 })
    expect(seen).toEqual([4, 5])
  })
})

describe("a snapshot that reaches the API", () => {
  const good = {
    ...{ room: "wiki:acme:42", upto: 9, data: "e30=", editor: 3 },
    ...{ text: { body: "hello", title: "Tide" }, version: true },
  }
  const read = (change: object) =>
    snapshotOf(JSON.stringify({ ...good, ...change }))

  test("comes back with only its own fields", () => {
    expect(read({ extra: 1 })).toEqual(good)
    const blank = { upto: 0, data: "", text: {}, editor: 0, version: false }
    expect(read(blank)).toEqual({ ...good, ...blank })
  })

  test("brings the text of each field without what Postgres refuses", () => {
    const text = { body: "a\0b\ud83d", "card:42": "", title: "\0😀" }
    expect(read({ text })?.text).toEqual({
      ...{ body: "ab\ufffd", "card:42": "", title: "😀" },
    })
  })

  test("carries a field named after an object's own method like any other", () => {
    const text = { constructor: "a", toString: "b" }
    const back = read({ text })?.text ?? {}
    expect(Object.entries(back)).toEqual(Object.entries(text))
  })

  test("with a wrong field, is refused", () => {
    for (const change of [
      ...[
        { text: [] },
        { text: ["a"] },
        { room: "a/b" },
        { room: undefined },
        { room: ["wiki:acme:42"] },
      ],
      ...[{ upto: -1 }, { upto: "9" }, { upto: 1.5 }, { upto: undefined }],
      ...[{ data: undefined }, { data: [1] }, { text: undefined }],
      ...[{ text: null }, { text: "hello" }, { text: 7 }],
      ...[{ text: { body: 1 } }, { text: { body: null } }],
      ...[{ text: { body: "a", "a b": "x" } }, { text: { "": "x" } }],
      ...[{ text: { ["__proto__"]: "x" } }, { text: { body: { a: "x" } } }],
      { text: { ["x".repeat(65)]: "x" } },
      ...[{ editor: -1 }, { editor: 65_536 }],
      ...[{ editor: undefined }, { version: undefined }, { version: 1 }],
    ])
      expect(read(change), JSON.stringify(change)).toBeNull()
    for (const body of ["", "{", "null", "[]", "7", '"x"', "{}"])
      expect(snapshotOf(body), body).toBeNull()
  })
})

describe("the answer to a snapshot", () => {
  test("comes back clean when it is valid", () => {
    expect(snapshotAnswerOf('{"outcome":"stored","last":9}')).toEqual({
      outcome: "stored",
    })
    expect(snapshotAnswerOf(`{"outcome":"gone","at":${T},"x":1}`)).toEqual({
      ...{ outcome: "gone", at: T },
    })
  })

  test("says that the whole room was deleted only when the API says so", () => {
    const gone = { outcome: "gone", at: T }
    const read = (more: object) =>
      snapshotAnswerOf(JSON.stringify({ ...gone, ...more }))
    expect(read({ room: true })).toEqual({ ...gone, room: true })
    for (const room of [false, "true", 1, null, "wiki:acme:42"])
      expect(read({ room }), JSON.stringify(room)).toEqual(gone)
  })

  // A proxy that answers 200 with a page of its own must not delete a room or confirm a snapshot.
  test.each([
    ...["", "{", "null", "[]", "7", "{}", "<html>", '"stored"', '["stored"]'],
    ...['{"ok":true}', '{"outcome":"gap","last":9}', '{"outcome":["stored"]}'],
    ...['{"outcome":"gone"}', '{"outcome":"gone","at":1800000000}'],
    ...['{"outcome":"gone","at":"x"}', '{"outcome":"gone","at":9999999999999}'],
  ])("is not an answer: %s", (body) => {
    expect(snapshotAnswerOf(body)).toBeNull()
  })
})

describe("the state of a cold block, with what each one keeps", () => {
  const read = (state: object) => stateOf(JSON.stringify(state))
  const snapshot = { upto: 4, data: "e30=", editor: 2 }
  const clients: [number, string][] = [
    [4_294_967_295, "system:realtime"],
    [7, "user:ana"],
  ]

  test("the doc brings the snapshot, the entries after it and the owner of each clientID", () => {
    const state: BlockState = {
      ...{ last: 6, snapshot, clients },
      entries: [row(5, { kind: "update", binds: [7] }), row(6, { at: 0 })],
    }
    expect(read({ ...state, extra: 1 })).toEqual(state)
  })

  test("a conversation brings only the end, and one that nobody used brings nothing", () => {
    const conversation = {
      ...{ last: 90, snapshot: null, clients: [] },
      entries: rows(41, 90),
    }
    expect(read(conversation)).toEqual(conversation)
    const blank = { last: 0, snapshot: null, entries: [], clients: [] }
    expect(read(blank)).toEqual(blank)
  })

  test("a conversation gives the ids from before, so that nobody saves twice", () => {
    const state = { last: 9, snapshot: null, clients: [], entries: rows(8, 9) }
    const ids = [
      ["m1", 1, "user:ana"],
      ["turn.x", 2, "agent:a"],
    ]
    expect(read({ ...state, ids })).toEqual({ ...state, ids })
    for (const wrong of [
      ...[null, {}, "m1", [["m1"]], [["m1", 1]], [["m1", "1", "user:ana"]]],
      ...[[["m1", -1, "user:ana"]], [[1, 1, "user:ana"]], [["m1", 1, null]]],
    ])
      expect(read({ ...state, ids: wrong }), JSON.stringify(wrong)).toBeNull()
  })

  test("a conversation gives the agents that every message calls, each one once", () => {
    const state = { last: 9, snapshot: null, clients: [], entries: rows(8, 9) }
    const agents = ["agent:a", "agent:b"]
    const ids = [["m1", 1, "user:ana"]]
    expect(read({ ...state, agents })).toStrictEqual({ ...state, agents })
    expect(read({ ...state, ids, agents })).toStrictEqual({
      ...{ ...state, ids, agents },
    })
    const twice = [...agents, "agent:a"]
    expect(read({ ...state, agents: twice })?.agents).toEqual(agents)
    for (const none of [{}, { agents: [] }])
      expect(read({ ...state, ...none })).toStrictEqual(state)
    for (const wrong of [
      ...[null, {}, "agent:a", [null], ["user:ana"], ["agent:a", "*"]],
      ["agent:a", "agent:b", "agent:c", "agent:d"],
    ])
      expect(
        read({ ...state, agents: wrong }),
        JSON.stringify(wrong),
      ).toBeNull()
  })

  test("a snapshot that falls short, or from an editor that does not exist, does not open the block", () => {
    const state = { last: 6, snapshot, clients, entries: rows(5, 6) }
    expect(read(state)).not.toBeNull()
    for (const change of [
      ...[{ snapshot: { ...snapshot, upto: 3 } }, { entries: rows(6, 6) }],
      ...[{ snapshot: { ...snapshot, upto: 7 } }, { snapshot: false }],
      ...[{ snapshot: { ...snapshot, editor: 65_536 } }],
      ...[{ snapshot: { ...snapshot, editor: undefined } }],
      ...[{ clients: [[-1, "user:ana"]] }, { clients: [[1.5, "user:ana"]] }],
      ...[{ clients: [[7, null]] }],
    ])
      expect(read({ ...state, ...change }), JSON.stringify(change)).toBeNull()
  })
})
