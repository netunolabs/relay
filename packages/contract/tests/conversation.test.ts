import { afterEach, describe, expect, test, vi } from "vitest"
import {
  agentsOf,
  applyLine,
  CLOCK_SKEW_MS,
  charsOf,
  cleanText,
  type DataPart,
  historyOf,
  type Line,
  MAX_AGENTS_ASKED,
  messageCallOf,
  type Part,
  partsOf,
  postOf,
  questionsOf,
} from "../src/index.ts"

const T = 1_800_000_000_000

afterEach(() => {
  vi.useRealTimers()
})

const text = (value: string): Part => ({ type: "text", text: value })
const tool = (id: string, data: unknown = null): DataPart => ({
  ...{ type: "data", id, name: "tool" },
  data,
})
const nested = (levels: number): unknown =>
  JSON.parse("[".repeat(levels) + "]".repeat(levels))

describe("the parts of a message", () => {
  test("come back in order, with only their own fields", () => {
    const parts = [text("a"), tool("t1", { x: [1, null, true] }), text("")]
    expect(partsOf(parts.map((p) => ({ ...p, extra: 1 })))).toEqual(parts)
    expect(partsOf([])).toEqual([])
    expect(partsOf([{ type: "data", id: "a", name: "b" }])).toEqual([
      { type: "data", id: "a", name: "b", data: null },
    ])
  })

  test("are all refused if a single one is wrong", () => {
    for (const bad of [
      ...[null, undefined, 7, "words", [], {}, { type: "text" }],
      ...[
        { type: "text", text: 1 },
        { type: "text", text: ["a"] },
      ],
      ...[
        { type: "image", text: "a" },
        { type: "__proto__", text: "a" },
      ],
      ...[
        { type: "data", id: "a" },
        { type: "data", name: "a", data: 1 },
      ],
      ...[
        { type: "data", id: 1, name: "a" },
        { type: "data", id: "a", name: {} },
      ],
    ])
      expect(partsOf([text("a"), bad]), JSON.stringify(bad)).toBeNull()
    for (const list of [null, undefined, "abc", 7, { length: 0 }])
      expect(partsOf(list), String(list)).toBeNull()
  })

  test("have up to a hundred levels each", () => {
    expect(partsOf([tool("a", nested(100))])).not.toBeNull()
    for (const levels of [101, 5_000, 200_000])
      expect(partsOf([tool("a", nested(levels))]), `${levels}`).toBeNull()
  })

  test("lose what Postgres refuses, wherever it is", () => {
    const [half, other] = ["\ud83d", "\ude00"]
    expect(cleanText(`a\0b${half}c${other}😀`)).toBe("ab\ufffdc\ufffd😀")
    const dirty = tool(`a\0${half}`, {
      [`k\0${half}`]: ["\0", { deep: `${other}x` }],
      kept: [1, false, null, "😀"],
    })
    const parts = partsOf([
      text(`\0hi${half}`),
      { ...dirty, name: "\0n" },
    ]) as Part[]
    expect(parts).toEqual([
      text("hi\ufffd"),
      {
        ...{ type: "data", id: "a\ufffd", name: "n" },
        data: {
          "k\ufffd": ["", { deep: "\ufffdx" }],
          kept: [1, false, null, "😀"],
        },
      },
    ])
    expect(JSON.stringify(parts)).not.toMatch(/\\u0000|\\ud8/)
  })

  test("keep a `__proto__` key as data, and change no object", () => {
    const data = JSON.parse('{"__proto__":{"admin":true},"constructor":1}')
    const [part] = partsOf([tool("a", data)]) as [DataPart]
    expect(JSON.stringify(part.data)).toBe(JSON.stringify(data))
    expect(({} as { admin?: boolean }).admin).toBeUndefined()
    expect((part.data as { admin?: boolean }).admin).toBeUndefined()
  })

  test("count in characters of JSON, with the quotes and the backslashes", () => {
    expect(charsOf([])).toBe(2)
    expect(charsOf([text('"')])).toBe('[{"type":"text","text":"\\""}]'.length)
  })
})

describe("a list of agents", () => {
  const some = Array.from({ length: MAX_AGENTS_ASKED }, (_, i) => `agent:a${i}`)

  test("comes back in order, each one once", () => {
    expect(agentsOf([])).toEqual([])
    expect(agentsOf(some)).toEqual(some)
    expect(agentsOf(["agent:b", "agent:a", "agent:b"])).toEqual([
      ...["agent:b", "agent:a"],
    ])
  })

  test("with too many, or with someone who is not an agent, is refused whole", () => {
    for (const bad of [
      ...[[...some, "agent:x"], ["agent:a", "user:ana"], ["system:routine"]],
      ...[["agent:"], ["agent:a b"], ["*"], [null], [["agent:a"]]],
      ...[null, undefined, "agent:a", 7, {}, { length: 1, 0: "agent:a" }],
    ])
      expect(agentsOf(bad), JSON.stringify(bad)).toBeNull()
  })
})

describe("the questions of an answer", () => {
  test("are all the ones it joins, or the only one", () => {
    expect(questionsOf({})).toEqual([])
    expect(questionsOf({ replyTo: "m1" })).toEqual(["m1"])
    const answers = ["m1", "m2"]
    expect(questionsOf({ replyTo: "m1", answers })).toEqual(answers)
  })
})

describe("a message that someone sends", () => {
  const good = { id: "m1", parts: [text("hi")], to: ["agent:a"] }
  const read = (change: object) => postOf({ ...good, ...change })

  test("comes back with only its own fields, and each agent once", () => {
    expect(
      read({ t: "post", conversation: "general", actor: "user:eve", seq: 9 }),
    ).toEqual(good)
    expect(read({ to: undefined })).toEqual({ ...good, to: [] })
    expect(read({ to: ["agent:a", "agent:b", "agent:a"] })?.to).toEqual([
      ...["agent:a", "agent:b"],
    ])
  })

  test("has a thousand parts at most", () => {
    const many = (length: number) => Array.from({ length }, () => text("a"))
    expect(read({ parts: many(1_000) })?.parts).toHaveLength(1_000)
    expect(read({ parts: many(1_001) })).toBeNull()
  })

  test("cannot use the id of an answer, nor ask a person", () => {
    const agents = Array.from(
      { length: MAX_AGENTS_ASKED + 1 },
      (_, i) => `agent:a${i}`,
    )
    expect(read({ to: agents.slice(1) })).not.toBeNull()
    for (const change of [
      ...[{ id: `turn.${crypto.randomUUID()}` }, { id: "" }, { id: 1 }],
      ...[{ id: undefined }, { id: "x".repeat(65) }, { id: "a\0" }],
      ...[{ to: agents }, { to: ["user:ana"] }, { to: ["*"] }, { to: null }],
      ...[{ to: "agent:a" }, { to: { length: 1, 0: "agent:a" } }],
      ...[{ to: ["agent:a", null] }, { parts: [] }, { parts: undefined }],
      ...[{ parts: "hi" }, { parts: [null] }],
    ])
      expect(read(change), JSON.stringify(change)).toBeNull()
  })
})

describe("a message sent through the API", () => {
  const good = {
    ...{
      conversation: "general",
      id: "m1",
      parts: [text("hi")],
      to: ["agent:b"],
    },
    ...{ actor: "agent:a", by: "user:ana", iat: T },
  }
  const { by: _, ...alone } = good
  const read = (change: object) => {
    vi.useFakeTimers({ now: T, toFake: ["Date"] })
    return messageCallOf({ ...good, ...change })
  }

  test("comes back with only its own fields, from an agent or a person", () => {
    expect(read({ extra: 1, seq: 9, status: "done" })).toEqual(good)
    const ana = { ...alone, actor: "user:ana" }
    const call = read({ actor: "user:ana", by: undefined })
    expect(call).toStrictEqual(ana)
  })

  test("does not have to call anyone, and each agent comes once", () => {
    expect(read({ to: undefined })?.to).toEqual([])
    expect(read({ to: ["agent:b", "agent:b"] })?.to).toEqual(["agent:b"])
  })

  test("can call another agent, or its own author: the app decides", () => {
    expect(read({ to: ["agent:b", "agent:a"] })?.to).toEqual([
      ...["agent:b", "agent:a"],
    ])
  })

  test("goes in a conversation of any name, and only there", () => {
    for (const conversation of ["a:b", "Support.2", "doc", "x".repeat(64)])
      expect(read({ conversation })?.conversation).toBe(conversation)
    for (const conversation of [
      ...[undefined, null, "", 7, "a b", "a/b", ":a", ["general"]],
      "x".repeat(65),
    ])
      expect(read({ conversation }), JSON.stringify(conversation)).toBeNull()
  })

  test("comes from an agent that acts for someone, or from a person acting alone", () => {
    for (const who of [
      ...[{ by: undefined }, { by: null }, { by: "agent:other" }, { by: "*" }],
      ...[{ actor: "user:ana" }, { actor: "user:ana", by: null }],
      ...[{ actor: "system:realtime", by: undefined }, { actor: "*" }],
      ...[{ actor: undefined }, { actor: ["agent:a"] }],
    ])
      expect(read(who), JSON.stringify(who)).toBeNull()
  })

  test("can come from the app alone, which calls an agent only on behalf of someone", () => {
    const app = { actor: "system:routine" }
    const signed = { ...good, ...app }
    expect(read(app)).toStrictEqual(signed)
    expect(read({ ...app, to: [] })).toStrictEqual({ ...signed, to: [] })
    const notice = { ...alone, ...app, to: [] }
    for (const to of [undefined, []])
      expect(read({ ...app, by: undefined, to })).toStrictEqual(notice)
    for (const change of [
      ...[{ by: undefined }, { by: undefined, to: ["agent:a", "agent:b"] }],
      ...[{ by: null, to: [] }, { by: "agent:a" }, { by: "system:routine" }],
      ...[{ actor: "system:" }, { actor: "system:a:b" }, { by: "*", to: [] }],
    ])
      expect(read({ ...app, ...change }), JSON.stringify(change)).toBeNull()
  })

  test("is never signed by the room itself", () => {
    for (const by of [undefined, "user:ana"])
      for (const to of [[], ["agent:b"]])
        expect(read({ actor: "system:realtime", by, to })).toBeNull()
  })

  test("has the time the permission was read, in ms, with little slack", () => {
    expect(read({ iat: T + CLOCK_SKEW_MS })).not.toBeNull()
    for (const iat of [
      ...[T + CLOCK_SKEW_MS + 1, T / 1000, 0, -T, T + 0.5],
      ...[String(T), null, undefined, Number.NaN],
    ])
      expect(read({ iat }), String(iat)).toBeNull()
  })

  test("follows the same rules as one written in the room, and arrives clean", () => {
    expect(read({ parts: [text("a\0b\ud83d")] })?.parts).toEqual([
      text("ab\ufffd"),
    ])
    for (const change of [
      ...[{ id: undefined }, { id: "turn.1" }, { parts: [] }, { parts: "hi" }],
      ...[{ parts: [null] }, { to: ["user:ana"] }, { to: null }],
      { to: ["agent:b", "agent:c", "agent:d", "agent:e"] },
    ])
      expect(read(change), JSON.stringify(change)).toBeNull()
    expect(messageCallOf({})).toBeNull()
  })
})

describe("a request for old messages", () => {
  const good = { conversation: "chat", before: 51, max: 20 }

  test("says which conversation, before which one, and how many", () => {
    expect(historyOf({ ...good, extra: 1 })).toStrictEqual(good)
    expect(historyOf({ conversation: "chat" })).toStrictEqual({
      conversation: "chat",
      max: 50,
    })
  })

  test("brings from one to two hundred", () => {
    for (const max of [1, 200])
      expect(historyOf({ ...good, max })?.max).toBe(max)
    for (const max of [0, -1, 201, 1.5, "20", null, Number.NaN])
      expect(historyOf({ ...good, max }), String(max)).toBeNull()
  })

  test("without a conversation, or with a `before` that is not a `seq`, is invalid", () => {
    expect(historyOf({ ...good, before: 1 })).not.toBeNull()
    for (const before of [0, -1, 1.5, "51", null, Infinity, 2 ** 53])
      expect(historyOf({ ...good, before }), String(before)).toBeNull()
    for (const conversation of [undefined, "", "a b", 7])
      expect(
        historyOf({ ...good, conversation }),
        String(conversation),
      ).toBeNull()
  })
})

describe("a piece of an answer", () => {
  const all = (lines: Line[]) => lines.reduce<Part[]>(applyLine, [])

  test("joins the text next to it, and puts the data in the order it came", () => {
    expect(
      all([
        ...[
          { type: "text", delta: "h" } as const,
          { type: "text", delta: "i" } as const,
        ],
        tool("t1", 1),
        { type: "text", delta: "!" },
        tool("t2"),
      ]),
    ).toEqual([text("hi"), tool("t1", 1), text("!"), tool("t2")])
  })

  test("with the id of data that is already there, replaces it in place", () => {
    const parts = [tool("t1", "running"), text("a"), tool("t2")]
    const next = applyLine(parts, { ...tool("t1", "done"), name: "other" })
    expect(next).toEqual([
      { ...tool("t1", "done"), name: "other" },
      ...parts.slice(1),
    ])
  })

  test("does not change the parts it was given", () => {
    const parts = [tool("t1", { n: 1 }), text("a")]
    const before = structuredClone(parts)
    for (const part of parts) Object.freeze(part)
    Object.freeze(parts)
    applyLine(parts, { type: "text", delta: "b" })
    applyLine(parts, tool("t1", { n: 2 }))
    applyLine(parts, tool("t9"))
    expect(parts).toEqual(before)
  })

  test("cut to any size, ends up the same", () => {
    const lines: Line[] = [
      ...[..."action and reaction"].map(
        (delta) => ({ type: "text", delta }) as const,
      ),
      tool("t1"),
      ...[..."end"].map((delta) => ({ type: "text", delta }) as const),
    ]
    const whole = all(lines)
    for (let cut = 0; cut <= lines.length; cut++) {
      const saved = JSON.parse(JSON.stringify(all(lines.slice(0, cut))))
      expect(lines.slice(cut).reduce(applyLine, saved)).toEqual(whole)
    }
  })
})
