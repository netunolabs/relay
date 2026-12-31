import { afterEach, describe, expect, test, vi } from "vitest"
import {
  CLOCK_SKEW_MS,
  type DocMessage,
  editOf,
  fieldOf,
  fromBase64Url,
  isEditor,
  type Opening,
  openingOf,
  packDoc,
  packOpen,
  readDoc,
  toBase64Url,
} from "../src/index.ts"

const T = 1_800_000_000_000

afterEach(() => {
  vi.useRealTimers()
})

describe("a doc frame", () => {
  const TYPES: DocMessage["t"][] = ["ask", "all", "edit", "saved", "open"]
  const data = new Uint8Array([0, 255, 7])

  test("goes and comes back with its type, its number and its bytes", () => {
    for (const t of TYPES)
      for (const n of [0, 1, 256, 2 ** 31, 2 ** 32 - 1])
        expect(readDoc(packDoc(t, n, data))).toEqual({ t, n, data })
    expect(readDoc(packDoc("ask"))).toEqual({
      ...{ t: "ask", n: 0 },
      data: new Uint8Array(),
    })
  })

  test("has each byte where the contract says", () => {
    expect([...packDoc("ask", 0)]).toEqual([1, 0, 0, 0, 0])
    expect([...packDoc("all", 1, data)]).toEqual([2, 0, 0, 0, 1, 0, 255, 7])
    expect([...packDoc("edit", 0x01020304)]).toEqual([3, 1, 2, 3, 4])
    expect([...packDoc("saved", 258)]).toEqual([4, 0, 0, 1, 2])
    expect([...packDoc("open", 3)]).toEqual([5, 0, 0, 0, 3])
  })

  test("read from a window of a larger buffer, takes nothing from its neighbor", () => {
    const frame = packDoc("edit", 9, data)
    const large = new Uint8Array(frame.length + 20).fill(170)
    large.set(frame, 10)
    const window = large.subarray(10, 10 + frame.length)
    expect(readDoc(window)).toEqual({ t: "edit", n: 9, data })
  })

  test("too short, or of a type nobody knows, is not a frame", () => {
    for (const bytes of [
      ...[[], [1], [1, 0, 0, 0], [3, 0, 0, 1]],
      ...[0, 6, 7, 127, 255].map((type) => [type, 0, 0, 0, 0, 1]),
    ])
      expect(readDoc(new Uint8Array(bytes)), String(bytes)).toBeNull()
  })

  test("fits the largest comeback from offline", () => {
    const all = new Uint8Array(3_000_000).fill(5)
    const read = readDoc(packDoc("all", 1, all))
    expect([read?.data.byteLength, read?.data.at(-1)]).toEqual([3_000_000, 5])
  })
})

describe("the opening of the doc", () => {
  const vector = new Uint8Array([2, 0, 255])
  const read = (frame: Uint8Array): Opening | null => {
    const message = readDoc(frame)
    return message && openingOf(message)
  }

  test("goes and comes back with the number, the editor and what the tab already has", () => {
    for (const n of [0, 1, 2 ** 32 - 1])
      for (const editor of [0, 3, 256, 65_535])
        for (const has of [vector, new Uint8Array([0]), new Uint8Array()]) {
          const opening = { n, editor, vector: has }
          expect(read(packOpen(opening))).toEqual(opening)
        }
  })

  test("has each byte where the contract says", () => {
    expect([...packOpen({ n: 9, editor: 258, vector })]).toEqual([
      ...[5, 0, 0, 0, 9, 1, 2, 2, 0, 255],
    ])
  })

  test("goes in the connection URL unchanged", () => {
    const opening = { n: 7, editor: 3, vector: vector.map((b) => b ^ 251) }
    const url = new URL("wss://relay.test/rooms/room")
    const text = toBase64Url(packOpen(opening))
    url.searchParams.set("doc", text)
    expect(url.search).toBe(`?doc=${text}`)
    const sent = url.searchParams.get("doc") ?? ""
    expect(read(fromBase64Url(sent))).toEqual(opening)
  })

  test("read from a window of a larger buffer, takes nothing from its neighbor", () => {
    const frame = packOpen({ n: 1, editor: 513, vector })
    const large = new Uint8Array(frame.length + 20).fill(170)
    large.set(frame, 11)
    const window = large.subarray(11, 11 + frame.length)
    expect(read(window)).toEqual({ n: 1, editor: 513, vector })
  })

  test("without the whole editor, or from another type of frame, is not an opening", () => {
    for (const data of [[], [1]])
      expect(read(packDoc("open", 1, new Uint8Array(data)))).toBeNull()
    for (const t of ["ask", "all", "edit", "saved"] as const)
      expect(read(packDoc(t, 1, new Uint8Array([0, 3, 0]))), t).toBeNull()
  })
})

describe("a field that an editor opened", () => {
  const good = { field: "body", seed: "paragraph" }
  const read = (change: object) => fieldOf({ ...good, ...change })

  test("comes back with only its name and that of its first block", () => {
    expect(read({ t: "field", block: "doc", extra: 1 })).toEqual(good)
  })

  test("has a free name, and a block with a Yjs name", () => {
    for (const change of [
      ...[{ field: "title" }, { field: "card:42.b_c-d" }, { field: "7" }],
      ...[{ field: "x".repeat(64) }, { field: "constructor" }],
      ...[{ seed: "taskList" }, { seed: "my-node_2" }, { seed: "H" }],
      { seed: "x".repeat(64) },
    ])
      expect(read(change)).toEqual({ ...good, ...change })
  })

  test("with either name out of format, or with accents, is refused", () => {
    const wrong = [undefined, null, "", 7, ["body"], {}, "a b", "a/b", "ação"]
    for (const v of [...wrong, "x".repeat(65), "-a", "_a", "a\n", "a\0"]) {
      expect(read({ field: v }), `field ${JSON.stringify(v)}`).toBeNull()
      expect(read({ seed: v }), `seed ${JSON.stringify(v)}`).toBeNull()
    }
    for (const seed of ["1a", "a:b", "a.b", "<p>"])
      expect(read({ seed }), seed).toBeNull()
    expect(fieldOf({})).toBeNull()
  })
})

test("the editor version is an integer from 0 to 65,535", () => {
  for (const v of [0, 1, 65_535]) expect(isEditor(v), String(v)).toBe(true)
  for (const v of [
    ...[-1, 65_536, 1.5, Number.NaN, Number.POSITIVE_INFINITY],
    ...["1", "", null, undefined, [1], {}, true],
  ])
    expect(isEditor(v), String(v)).toBe(false)
})

describe("an edit through the API", () => {
  const good = {
    ...{ op: "op-1", actor: "agent:writer", by: "user:ana" },
    ...{ name: "Writer", iat: T, editor: 3, update: "AAA=" },
  }
  const read = (change: object) => {
    vi.useFakeTimers({ now: T, toFake: ["Date"] })
    return editOf({ ...good, ...change })
  }

  test("comes back with only its own fields, from an agent or a person", () => {
    expect(read({ extra: 1, level: "admin" })).toEqual(good)
    const { by: _, ...alone } = good
    const ana = { ...alone, actor: "user:ana" }
    expect(read({ actor: "user:ana", by: undefined })).toEqual(ana)
    const presence = { anchor: 1 }
    expect(read({ presence })).toEqual({ ...good, presence })
  })

  test("comes from an agent that acts for someone, or from a person acting alone", () => {
    for (const who of [
      ...[{ by: undefined }, { by: null }, { by: "agent:other" }, { by: "*" }],
      ...[{ actor: "user:ana" }, { actor: "user:ana", by: null }],
      ...[{ actor: "system:realtime", by: undefined }, { actor: "*" }],
      ...[{ actor: undefined }, { actor: ["agent:writer"] }],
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

  test("with a field out of format, or too large, is refused", () => {
    expect(read({ name: "x".repeat(200) })).not.toBeNull()
    const wide = (n: number) => ({ presence: { a: "x".repeat(n - 8) } })
    expect(read(wide(4_000))).not.toBeNull()
    for (const change of [
      ...[{ op: "" }, { op: "a b" }, { op: "x".repeat(65) }, { op: 1 }],
      ...[{ name: "x".repeat(201) }, { name: undefined }, { name: 7 }],
      ...[{ editor: -1 }, { editor: 65_536 }, { editor: "3" }],
      ...[{ editor: undefined }, { update: "" }, { update: undefined }],
      ...[{ update: [1, 2] }, wide(4_001)],
      ...[{ presence: null }, { presence: "reading" }, { presence: [] }],
    ])
      expect(read(change), JSON.stringify(change).slice(0, 80)).toBeNull()
    const deep = `${'{"0":'.repeat(10_000)}1${"}".repeat(10_000)}`
    expect(read({ presence: JSON.parse(deep) })).toBeNull()
    expect(editOf({})).toBeNull()
  })
})
