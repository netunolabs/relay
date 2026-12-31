import { afterEach, describe, expect, test, vi } from "vitest"
import {
  answerOf,
  batchOf,
  CALL_MS,
  fromBase64,
  fromBase64Url,
  isAgent,
  isId,
  isName,
  isPast,
  isPerson,
  isRoom,
  isSession,
  isSystem,
  isWho,
  kindOf,
  MAX_KICK_ROOMS,
  MAX_KICK_WHO,
  namesOf,
  parseKick,
  personOf,
  REALTIME,
  sessionOf,
  stateOf,
  toBase64,
  toBase64Url,
} from "../src/index.ts"

const ID = "x".repeat(64)
const T = 1_800_000_000_000

const stopClock = () => vi.useFakeTimers({ now: T, toFake: ["Date"] })
afterEach(() => {
  vi.useRealTimers()
})

function each(check: (v: unknown) => boolean, yes: unknown[], no: unknown[]) {
  const label = (v: unknown) => JSON.stringify(v) ?? String(v)
  for (const v of yes) expect(check(v), label(v)).toBe(true)
  for (const v of no) expect(check(v), label(v)).toBe(false)
}

const NOT_TEXT = [null, undefined, 7, {}, { toString: () => "test:1" }]

describe("names", () => {
  // Valid for a room and for what is inside it.
  const free = ["room", "test:1", "wiki:acme:42", "a:b:c:d", "Room.1_x-Y", "7"]
  const odd = [
    ...["", " ", ":acme", ".a", "..", "_a", "-a", "__proto__", "*"],
    ...["a b", "a/b", "a\\b", "ação", "a%2Fb", "a?b", "a#b", "a@b", "a,b"],
    ...["acme\n", " acme", "a\0", ...NOT_TEXT, ["acme"]],
  ]

  test("of rooms are free, up to 128 characters, without accents or spaces", () => {
    const fits = [...free, "ws:", "page::1", "constructor", ID + ID]
    each(isRoom, fits, [...odd, `${ID}${ID}x`])
  })

  test("of fields and conversations are too, up to 64", () => {
    each(isName, [...free, "constructor", ID], [...odd, `${ID}x`])
  })

  test("of rooms go in a path unchanged", () => {
    for (const room of [...free, "a..b", "a.", "a:", "a:.."]) {
      const path = `/internal/rooms/${room}/event`
      expect(new URL(`https://relay.test${path}`).pathname).toBe(path)
    }
  })

  test("tell a person, an agent and a bare id apart", () => {
    const wrong = ["", "user:", "ana", `user:${ID}x`, "user:a:b", "USER:ana"]
    each(isPerson, ["user:ana", `user:${ID}`], [...wrong, "agent:a", "*"])
    each(isAgent, ["agent:writer"], [...wrong, "user:ana", "*"])
    each(isId, ["s1", "a_b-C", ID], ["", `${ID}x`, "a:b", "a b", ...NOT_TEXT])
  })

  test("let the app speak for itself with any but the room's own", () => {
    const wrong = ["", "system:", "system", "system:a:b", `system:${ID}x`]
    const others = ["SYSTEM:app", "system:app\n", "user:ana", "agent:a", "*"]
    each(
      isSystem,
      ["system:routine", "system:realtime2", `system:${ID}`],
      [...wrong, ...others, REALTIME, ...NOT_TEXT, ["system:routine"]],
    )
    expect(REALTIME).toBe("system:realtime")
    for (const check of [isPerson, isAgent, isWho])
      expect(check("system:routine")).toBe(false)
  })

  test("tell a session apart from whoever entered with it", () => {
    const who = [sessionOf("s1"), "user:ana", "agent:session", "*"]
    expect(who.map(isSession)).toEqual([true, false, false, false])
  })

  test("say whom a kick can reach", () => {
    each(
      isWho,
      ["user:ana", "agent:writer", "session:s1", "*"],
      ["", "**", "*:*", "ana", "system:realtime", "user:*", "*\n", ...NOT_TEXT],
    )
  })

  test("of rooms have their kind before the first colon", () => {
    expect(
      ["test:1", "wiki:acme:42", "tests:1", "Test:1", "test.a:1"].map(kindOf),
    ).toEqual(["test", "wiki", "tests", "Test", "test.a"])
  })

  test("of rooms without a colon have no kind, not even `test`", () => {
    expect(["test", "room", ""].map(kindOf)).toEqual(["", "", ""])
  })

  test("of an agent are two: its own, and that of the person whose limits it spends", () => {
    const [ana, agent] = [
      { sub: "user:ana", sid: "s1" },
      { sub: "agent:writer", by: "user:ana" },
    ]
    expect([personOf(ana), personOf(agent)]).toEqual(["user:ana", "user:ana"])
    expect(namesOf(ana)).toEqual(["user:ana", sessionOf("s1")])
    expect(namesOf(agent)).toEqual(["agent:writer", "user:ana"])
    expect(namesOf(ana).every(isWho)).toBe(true)
  })
})

describe("base64", () => {
  test("goes and comes back with any byte and any size", () => {
    const large = new Uint8Array(100_001).map((_, i) => i * 31)
    for (const size of [0, 1, 2, 3, 255, 0x8000, 0x8001, large.length]) {
      const bytes = large.subarray(0, size)
      expect(fromBase64(toBase64(bytes))).toEqual(bytes)
      expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes)
    }
  })

  test("for a URL is the same as Node's, without the three signs that break one", () => {
    const bytes = new Uint8Array([251, 255, 254, 62, 63])
    expect(toBase64(bytes)).toBe("+//+Pj8=")
    expect(toBase64Url(bytes)).toBe("-__-Pj8")
    expect(toBase64Url(bytes)).toBe(Buffer.from(bytes).toString("base64url"))
  })
})

describe("a time", () => {
  test("counts in ms, as an integer, and up to one minute ahead", () => {
    stopClock()
    each(
      (at) => isPast(at),
      [T, T - 1, T + CALL_MS, 1e12 + 1],
      [
        ...[T + CALL_MS + 1, T / 1000, 1e12, 0, -T, T + 0.5],
        ...[Number.NaN, Number.POSITIVE_INFINITY, String(T), "now"],
        ...NOT_TEXT,
      ],
    )
  })

  test("can have less slack", () => {
    stopClock()
    expect([isPast(T + 5, 5), isPast(T + 6, 5)]).toEqual([true, false])
  })
})

describe("a kick request", () => {
  const good = { who: ["user:ana"], rooms: ["test:1"], at: T }

  test("comes back with only its own fields", () => {
    stopClock()
    expect(parseKick({ ...good, extra: 1 })).toEqual(good)
  })

  test("fits up to a hundred names and a thousand rooms", () => {
    stopClock()
    const who = Array<string>(MAX_KICK_WHO).fill("user:ana")
    const rooms = Array<string>(MAX_KICK_ROOMS).fill("test:1")
    expect(parseKick({ ...good, who, rooms })).not.toBeNull()
    expect(parseKick({ ...good, who: [...who, "*"] })).toBeNull()
    expect(parseKick({ ...good, rooms: [...rooms, "test:2"] })).toBeNull()
  })

  test("with one wrong item is refused whole", () => {
    stopClock()
    for (const bad of [
      ...[{ who: [] }, { who: "user:ana" }, { who: undefined }],
      ...[{ who: ["user:ana", "ana"] }, { who: { length: 1, 0: "*" } }],
      ...[{ rooms: [] }, { rooms: "test:1" }, { rooms: ["test:1", "a b"] }],
      ...[{ rooms: null }, { at: undefined }, { at: "now" }],
      ...[{ at: null }, { at: T / 1000 }, { at: T + CALL_MS + 1 }],
      { person: "user:ana" },
    ])
      expect(parseKick({ ...good, ...bad }), JSON.stringify(bad)).toBeNull()
  })
})

describe("a kick from every room", () => {
  const good = { who: ["user:ana", "agent:writer"], at: T }

  test("is the one that does not name the rooms, and `rooms` tells the two types apart", () => {
    stopClock()
    const everywhere = parseKick({ ...good, extra: 1 })
    expect(everywhere).toEqual(good)
    expect(everywhere?.rooms).toBeUndefined()
    const some = parseKick({ ...good, rooms: ["test:1"] })
    expect(some?.rooms).toEqual(["test:1"])
  })

  test("of a session must say whose it is", () => {
    stopClock()
    const who = ["user:ana", sessionOf("s1")]
    const person = "user:ana"
    expect(parseKick({ ...good, who })).toBeNull()
    expect(parseKick({ who, at: T, person })).toEqual({ who, at: T, person })
    // With the rooms named, each one finds the session itself.
    expect(parseKick({ who, at: T, rooms: ["test:1"] })).not.toBeNull()
  })

  test("cannot be for everyone, nor have a wrong item", () => {
    stopClock()
    for (const bad of [
      ...[{ who: ["*"] }, { who: ["user:ana", "*"] }],
      ...[{ who: ["*"], person: "user:ana" }, { who: [] }, { who: ["ana"] }],
      ...[{ rooms: [] }, { rooms: null }, { at: undefined }, { at: T / 1000 }],
      ...[{ person: "agent:writer" }, { person: "ana" }, { person: null }],
      { who: Array<string>(MAX_KICK_WHO + 1).fill("user:ana") },
    ])
      expect(parseKick({ ...good, ...bad }), JSON.stringify(bad)).toBeNull()
  })
})

describe("the sync answer", () => {
  test("comes back clean when it is valid", () => {
    stopClock()
    for (const outcome of ["stored", "gap", "diverged"])
      expect(answerOf(JSON.stringify({ outcome, last: 0, x: 1 }))).toEqual({
        outcome,
        last: 0,
      })
    expect(answerOf(`{"outcome":"gone","at":${T}}`)).toEqual({
      outcome: "gone",
      at: T,
    })
  })

  test.each([
    ...["", "{", "null", "[]", '"stored"', "7", "{}", "<html>"],
    ...['"9"', "-1", "1.5", "null", "9007199254740993", "1e999"].map(
      (last) => `{"outcome":"stored","last":${last}}`,
    ),
    '{"outcome":"stored"}',
    '{"outcome":"ok","last":9}',
    '{"last":9}',
    '{"outcome":"gone"}',
    '{"outcome":"gone","last":9}',
    '{"outcome":"gone","at":1800000000}',
    '{"outcome":"gone","at":9999999999999}',
  ])("is not an answer: %s", (body) => {
    expect(answerOf(body)).toBeNull()
  })
})

describe("the state of a cold block", () => {
  const entry = {
    ...{ seq: 1, kind: "line", actor: "user:ana", by: null },
    ...{ at: T, binds: null, data: "e30=" },
  }
  const good = { last: 1, snapshot: null, entries: [entry], clients: [] }
  const read = (change: object) =>
    stateOf(JSON.stringify({ ...good, ...change }))

  test("when whole, opens the block, with or without a snapshot", () => {
    const snapshot = { upto: 0, data: "e30=", editor: 3 }
    expect(read({})).toEqual(good)
    expect(read({ snapshot })).toEqual({ ...good, snapshot })
    expect(read({ snapshot: undefined })).toEqual(good)
    expect(read({ last: 0, entries: [] })?.entries).toEqual([])
  })

  test("when only half there, does not open it", () => {
    for (const body of ["", "{", "null", "[]", "7", "{}", '{"error":"x"}'])
      expect(stateOf(body), body).toBeNull()
    for (const change of [
      ...[{ last: undefined }, { last: -1 }, { last: "1" }, { last: 1.5 }],
      ...[{ entries: undefined }, { entries: {} }, { entries: [null] }],
      ...["seq", "kind", "actor", "data"].map((k) => ({
        entries: [entry, { ...entry, [k]: undefined }],
      })),
      ...[{ by: undefined }, { by: 1 }, { binds: "1" }, { binds: ["1"] }].map(
        (wrong) => ({ entries: [{ ...entry, ...wrong }] }),
      ),
      ...[{ clients: undefined }, { clients: {} }, { clients: [["1", "a"]] }],
      ...[{ clients: [[1]] }, { clients: [null] }],
    ])
      expect(read(change), JSON.stringify(change)).toBeNull()
  })

  test("with a broken snapshot, does not open it either", () => {
    for (const snapshot of [
      ...["x", {}, { upto: 1, editor: 0 }, { data: "e30=", editor: 0 }],
      ...[
        { upto: 1, data: "e30=" },
        { upto: 1, data: "e30=", editor: -1 },
      ],
    ])
      expect(read({ snapshot }), JSON.stringify(snapshot)).toBeNull()
  })

  const run = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({
      ...entry,
      seq: from + i,
    }))
  const upto = (n: number) => ({ upto: n, data: "e30=", editor: 0 })

  test("can start in the middle, but reaches the last entry without skipping any", () => {
    for (const change of [
      { last: 9, entries: run(5, 9) },
      { last: 9, entries: run(5, 9), snapshot: upto(4) },
      { last: 9, entries: run(3, 9), snapshot: upto(4) },
      { last: 9, entries: [], snapshot: upto(9) },
    ])
      expect(read(change), JSON.stringify(change)).toMatchObject(change)
    for (const change of [
      { last: 5, entries: [] },
      { last: 5, entries: [], snapshot: upto(4) },
      { last: 5, entries: [], snapshot: upto(6) },
      { last: 9, entries: run(1, 8) },
      { last: 9, entries: run(1, 10) },
      { last: 9, entries: [...run(1, 3), ...run(5, 9)] },
      { last: 9, entries: run(1, 9).reverse() },
      { last: 9, entries: run(6, 9), snapshot: upto(4) },
    ])
      expect(read(change), JSON.stringify(change)).toBeNull()
  })

  test("the batch that reaches the API has the entries it says it has", () => {
    const batch = {
      ...{ room: "test:1", block: "conversation:general", from: 2, to: 4 },
      entries: run(2, 4),
    }
    const parse = (change: object) =>
      batchOf(JSON.stringify({ ...batch, ...change }))
    expect(parse({ extra: 1 })).toEqual(batch)
    expect(parse({ block: "doc" })).toEqual({ ...batch, block: "doc" })
    for (const change of [
      ...[{ room: "a/b" }, { room: undefined }, { from: 0, entries: [] }],
      ...[{ block: undefined }, { block: null }, { block: "general" }],
      ...[
        { block: "conversation:" },
        { block: "conversation:a b" },
        { block: ["doc"] },
      ],
      ...[{ from: 1 }, { from: "2" }, { to: 5 }, { to: 3 }, { to: undefined }],
      ...[{ entries: [] }, { entries: {} }, { entries: [null, null, null] }],
      ...[{ entries: run(3, 5) }, { entries: [...run(2, 3), ...run(5, 5)] }],
      { entries: run(2, 4).map((e) => ({ ...e, at: "now" })) },
    ])
      expect(parse(change), JSON.stringify(change)).toBeNull()
    for (const body of ["", "{", "null", "[]", "7"])
      expect(batchOf(body), body).toBeNull()
  })
})
