import { describe, expect, test } from "vitest"
import {
  type Block,
  conversationBlock,
  conversationOf,
  DOC,
  isBlock,
} from "../src/index.ts"

const LONG = "x".repeat(64)

describe("a block of the room", () => {
  test("is the doc, or a conversation with its name", () => {
    expect([DOC, conversationBlock("general")]).toEqual([
      "doc",
      "conversation:general",
    ])
    for (const v of [
      "doc",
      "conversation:general",
      "conversation:Support.2_a-b",
      `conversation:${LONG}`,
    ])
      expect(isBlock(v), v).toBe(true)
  })

  test("says which conversation it is, even with a name that looks like another block", () => {
    expect(conversationOf(DOC)).toBeNull()
    for (const conversation of [
      "general",
      "a:b",
      "doc",
      "conversation:general",
      "constructor",
    ]) {
      expect(conversationOf(conversationBlock(conversation))).toBe(conversation)
      expect(isBlock(conversationBlock(conversation)), conversation).toBe(true)
    }
  })

  test("of another type, or with an invalid name, is not a block", () => {
    for (const v of [
      ...[
        "",
        "Doc",
        "docs",
        "doc:",
        "doc:a",
        " doc",
        "doc\n",
        "conversation",
        "general",
      ],
      ...[
        "conversation:",
        "conversation::a",
        "conversation: a",
        "conversation:a/b",
        "conversation:a b",
        "CONVERSATION:a",
      ],
      ...[
        `conversation:${LONG}x`,
        "conversation:a\n",
        "storage",
        "xconversation:a",
        "presence",
      ],
      ...[null, undefined, 7, {}, ["doc"], { toString: () => "doc" }],
    ])
      expect(isBlock(v), JSON.stringify(v)).toBe(false)
  })

  test("once checked, is a block for the types too", () => {
    const from = (v: unknown): Block | null => (isBlock(v) ? v : null)
    expect([from("conversation:general"), from("room")]).toEqual([
      "conversation:general",
      null,
    ])
  })
})
