import { describe, expect, test } from "vitest"
import {
  MAX_CURSOR_CHARS,
  MAX_LINE_CHARS,
  turnLineOf,
  turnOf,
} from "../src/index.ts"

const read = (line: unknown) => turnLineOf(JSON.stringify(line))

describe("the request that reaches whoever answers", () => {
  const question = {
    ...{ id: "m1", seq: 1, actor: "user:ana", by: null, at: 1 },
    ...{ parts: [{ type: "text", text: "hi" }], status: "done" },
  }
  const good = {
    ...{ room: "wiki:acme:42", conversation: "chat", turn: "turn.1" },
    ...{ agent: "agent:writer", by: "user:ana", messages: [question] },
    replyTo: "m1",
  }
  const again = { answers: ["m1", "m2"], after: "c:7" }

  test("comes back with only its own fields", () => {
    expect(turnOf({ ...good, extra: 1 })).toStrictEqual(good)
    const whole = { ...good, ...again }
    expect(turnOf({ ...whole, extra: 1 })).toStrictEqual(whole)
  })

  test("can have a question that is not the last message, or not among them", () => {
    const later = { ...question, id: "m2", seq: 2 }
    const messages = [question, later]
    expect(turnOf({ ...good, messages })?.replyTo).toBe("m1")
    expect(turnOf({ ...good, messages: [later] })?.replyTo).toBe("m1")
  })

  test("fits a mark up to the limit", () => {
    const after = "x".repeat(MAX_CURSOR_CHARS)
    expect(turnOf({ ...good, after })?.after).toBe(after)
  })

  test("with a wrong field, is refused", () => {
    for (const change of [
      ...[
        { room: "a/b" },
        { conversation: "" },
        { conversation: undefined },
        { turn: 7 },
      ],
      ...[{ agent: "user:ana" }, { by: "agent:writer" }, { by: undefined }],
      ...[{ messages: [] }, { messages: {} }, { messages: [null] }],
      ...[{ messages: [{ ...question, parts: "hi" }] }],
      ...[{ messages: [{ ...question, id: 1 }] }],
      ...[{ messages: [{ ...question, actor: null }] }],
      ...[{ replyTo: null }, { replyTo: 1 }, { replyTo: ["m1"] }],
      ...[{ answers: [] }, { answers: ["m1", 2] }, { answers: [null] }],
      ...[{ answers: null }, { answers: "m1" }, { answers: { 0: "m1" } }],
      ...[{ after: "" }, { after: null }, { after: 7 }, { after: ["c"] }],
      { after: "x".repeat(MAX_CURSOR_CHARS + 1) },
    ])
      expect(turnOf({ ...good, ...change }), JSON.stringify(change)).toBeNull()
  })
})

describe("a line of an agent's answer", () => {
  test("comes back with only its own fields", () => {
    const tool = { type: "data", id: "t1", name: "tool", data: { q: 1 } }
    const parts = [{ type: "text", text: "hi" }, tool]
    for (const line of [
      { type: "text", delta: "hi" },
      { type: "text", delta: "" },
      tool,
      { type: "ping" },
      { type: "mark", cursor: "c:7" },
      { type: "mark", cursor: "x".repeat(MAX_CURSOR_CHARS) },
      { type: "finish" },
      { type: "finish", parts },
      { type: "finish", parts: [] },
      { type: "error", code: "rate_limited" },
    ])
      expect(read({ ...line, extra: 1, usage: {} })).toEqual(line)
  })

  test("that finishes with null parts is a finish without parts", () => {
    expect(read({ type: "finish", parts: null })).toEqual({ type: "finish" })
  })

  test("that finishes carries as many parts as the answer has", () => {
    const parts = Array.from({ length: 9_000 }, (_, i) => ({
      ...{ type: "data", id: `t${i}`, name: "tool" },
      data: i,
    }))
    expect(read({ type: "finish", parts })).toEqual({ type: "finish", parts })
  })

  test("of a type the room does not know counts as a sign of life", () => {
    for (const line of [
      ...[{ type: "trace", x: 1 }, { type: "session" }, { type: 7 }, {}, []],
      ...[{ type: "toString" }, { type: null }, { type: ["text"] }],
      ...[{ type: "Mark", cursor: "a" }, { type: "marks" }, { cursor: "a" }],
    ])
      expect(read(line), JSON.stringify(line)).toEqual({ type: "ping" })
  })

  test("with an invalid mark leaves the previous one in force", () => {
    for (const cursor of [
      ...[undefined, null, 7, "", ["a"], "x".repeat(MAX_CURSOR_CHARS + 1)],
      ...["a\0", "a\ud83d"],
    ])
      expect(read({ type: "mark", cursor }), String(cursor)).toEqual({
        type: "ping",
      })
  })

  test("is not a line when damaged", () => {
    for (const text of [
      ...["", " ", "{", "null", "7", '"text"', "<html>", "undefined"],
      ...['{"type":"text"', '{"type":"text"}{"type":"text"}'],
    ])
      expect(turnLineOf(text), text).toBeNull()
    for (const line of [
      ...[{ type: "text" }, { type: "text", delta: 1 }],
      ...[
        { type: "text", delta: null },
        { type: "text", text: "hi" },
      ],
      ...[
        { type: "data", id: "a" },
        { type: "data", name: "a", data: 1 },
      ],
      { type: "finish", parts: "hi" },
      { type: "finish", parts: [{ type: "text", text: "a" }, null] },
    ])
      expect(read(line), JSON.stringify(line)).toBeNull()
  })

  test("does not bring what Postgres refuses, not even in the reason for an error", () => {
    expect(turnLineOf('{"type":"text","delta":"a\\u0000b\\ud83d"}')).toEqual({
      type: "text",
      delta: "ab\ufffd",
    })
    expect(turnLineOf('{"type":"error","code":"a\\u0000b\\ud83d"}')).toEqual({
      type: "error",
      code: "ab\ufffd",
    })
    expect(
      turnLineOf('{"type":"data","id":"a","name":"b","data":["\\u0000"]}'),
    ).toEqual({ type: "data", id: "a", name: "b", data: [""] })
  })

  test("gives the reason for an error as a short text, whatever it is", () => {
    const codeOf = (code: unknown) =>
      (read({ type: "error", code }) as { code: string }).code
    expect(codeOf("x".repeat(100))).toBe("x".repeat(64))
    expect(codeOf(429)).toBe("429")
    for (const code of [
      undefined,
      null,
      {},
      [["a"]],
      { toString: "x" },
      "",
      "\0",
    ])
      expect(codeOf(code), JSON.stringify(code)).toBe("error")
    const cut = codeOf(`${"x".repeat(63)}😀`)
    expect([cut.length, cut.isWellFormed()]).toEqual([64, true])
  })

  test("is damaged when too deep, and does not crash whoever reads it", () => {
    const deep = "[".repeat(200_000) + "]".repeat(200_000)
    const lines = [
      `{"type":"data","id":"a","name":"b","data":${deep}}`,
      `{"type":"finish","parts":[{"type":"data","id":"a","name":"b","data":${deep}}]}`,
      `{"type":"finish","parts":${deep}}`,
    ]
    for (const line of lines) expect(turnLineOf(line)).toBeNull()
    expect(turnLineOf(`{"type":"error","code":${deep}}`)).toEqual({
      type: "error",
      code: "error",
    })
  })

  test("can be as long as the room agrees to read", () => {
    const delta = "x".repeat(
      MAX_LINE_CHARS - '{"type":"text","delta":""}'.length,
    )
    expect(read({ type: "text", delta })).toEqual({ type: "text", delta })
  })
})
