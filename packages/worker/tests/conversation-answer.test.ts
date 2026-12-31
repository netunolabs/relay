import {
  applyLine,
  charsOf,
  type Line,
  MAX_ANSWER_CHARS,
  MAX_LINE_CHARS,
  type Part,
  type Turn,
} from "@netunolabs/relay-contract"
import { describe, expect, test } from "vitest"
import { Answer } from "../src/conversation/answer.ts"
import { LineTooLong, linesOf } from "../src/conversation/lines.ts"
import { AGENT, text } from "./conversation-peer.ts"

const turn = (): Turn => ({
  id: "turn.1",
  agent: AGENT,
  by: "user:ana",
  replyTo: "q",
  at: 0,
  v: 0,
  parts: [],
})

const LETTERS = ["a", '"', "\\", "\n", "é", "😀", "\u2028", ""]
const pick = <T>(list: T[]): T =>
  list[Math.floor(Math.random() * list.length)] as T

const someLine = (): Line =>
  Math.random() < 0.7
    ? { type: "text", delta: pick(LETTERS) + pick(LETTERS) }
    : {
        type: "data",
        id: pick(["a", "b", "c"]),
        name: "tool",
        data: pick<unknown>([null, 1, "é\n", { q: [1, 2] }]),
      }

describe("an answer being written", () => {
  test("knows its own size, and the frames build the same parts", () => {
    for (let round = 0; round < 50; round++) {
      const answer = new Answer(turn(), [])
      let [screen, v]: [Part[], number] = [[], 0]
      const show = () => {
        for (const frame of answer.next()) {
          expect(frame.v).toBe(++v)
          screen = frame.lines.reduce(applyLine, screen)
        }
      }
      for (let i = 0; i < 40; i++) {
        expect(answer.say(someLine())).toBe(true)
        expect(answer.chars).toBe(charsOf(answer.turn.parts))
        if (Math.random() < 0.3) show()
      }
      show()
      expect(screen).toEqual(answer.turn.parts)
      expect(answer.next()).toEqual([])
    }
  })

  test("sends in one frame only what was said together, already added up", () => {
    const answer = new Answer(turn(), [])
    const tool = (data: number) =>
      ({ type: "data", id: "t", name: "tool", data }) as const
    for (const line of ["a", "b", tool(1), "c", tool(2)])
      answer.say(
        typeof line === "string" ? { type: "text", delta: line } : line,
      )
    expect(answer.next()).toEqual([
      {
        id: "turn.1",
        v: 1,
        lines: [
          { type: "text", delta: "ab" },
          tool(2),
          { type: "text", delta: "c" },
        ],
      },
    ])
  })

  test("never goes over the limit, whatever the text", () => {
    for (const letter of LETTERS.slice(0, -1)) {
      const answer = new Answer(turn(), [])
      const delta = letter.repeat(40_000)
      let says = 0
      while (answer.say({ type: "text", delta })) says++
      expect(says).toBeLessThan(13)
      const chars = charsOf(answer.turn.parts)
      expect(chars).toBeLessThanOrEqual(MAX_ANSWER_CHARS)
      expect(MAX_ANSWER_CHARS - chars).toBeLessThan(6)
      expect(JSON.stringify(answer.turn.parts)).not.toMatch(/\\ud[89a-f]/)
    }
  })

  test("goes back to the mark, and carries on as if nothing had come after it", () => {
    const answer = new Answer(turn(), [])
    const say = (delta: string) => answer.say({ type: "text", delta })
    expect(answer.rewind()).toBe(false)
    say("so far")
    answer.reach("7")
    expect(answer.rewind()).toBe(false)
    expect(answer.next()).toHaveLength(1)
    say(", and a tail")
    answer.say({ type: "data", id: "t", name: "tool", data: 1 })
    expect(answer.rewind()).toBe(true)
    expect(answer.turn.parts).toEqual(text("so far"))
    expect(answer.chars).toBe(charsOf(answer.turn.parts))
    expect(answer.next()).toEqual([])
    say("!")
    expect(answer.turn.parts).toEqual(text("so far!"))
    expect(answer.next()).toMatchObject([
      { v: 2, lines: [{ type: "text", delta: "!" }] },
    ])
  })
})

describe("the lines of an answer", () => {
  const bodyOf = (...chunks: string[]) => {
    const seen = { cancelled: false }
    const body = new ReadableStream<Uint8Array>({
      start(out) {
        for (const c of chunks) out.enqueue(new TextEncoder().encode(c))
      },
      cancel() {
        seen.cancelled = true
      },
    })
    return { body, seen }
  }

  test("arrive whole, accents included, however the network cuts them", async () => {
    const all = `one\n\ntwo\r\n${"café".repeat(100)}\nend`
    for (const size of [1, 2, 3, 7, 1_000]) {
      const bytes = new TextEncoder().encode(all)
      const body = new ReadableStream<Uint8Array>({
        start(out) {
          for (let i = 0; i < bytes.length; i += size)
            out.enqueue(bytes.slice(i, i + size))
          out.close()
        },
      })
      const lines: string[] = []
      const { signal } = new AbortController()
      for await (const l of linesOf(body, signal, () => {})) lines.push(l)
      expect(lines).toEqual(["one", "two\r", "café".repeat(100), "end"])
    }
  })

  test("above the limit stop the read, even in a single piece", async () => {
    for (const chunks of [
      ["x".repeat(MAX_LINE_CHARS + 1)],
      ["x".repeat(MAX_LINE_CHARS), "x"],
    ]) {
      const { body, seen } = bodyOf(...chunks)
      const { signal } = new AbortController()
      const read = linesOf(body, signal, () => {}).next()
      await expect(read).rejects.toBeInstanceOf(LineTooLong)
      expect(seen.cancelled).toBe(true)
    }
  })

  test("cancelled in the middle of the wait, hang up on the other side", async () => {
    const { body, seen } = bodyOf("one\n")
    const cut = new AbortController()
    const lines = linesOf(body, cut.signal, () => {})
    expect((await lines.next()).value).toBe("one")
    const next = lines.next()
    cut.abort(new Error("stopped"))
    await expect(next).rejects.toThrow("stopped")
    expect(seen.cancelled).toBe(true)
  })

  test("and so do lines dropped midway", async () => {
    const { body, seen } = bodyOf("one\ntwo\n")
    const { signal } = new AbortController()
    for await (const _ of linesOf(body, signal, () => {})) break
    expect(seen.cancelled).toBe(true)
  })
})

describe("an answer replaced at the end", () => {
  const tools = (length: number): Part[] =>
    Array.from({ length }, (_, i) => ({
      ...{ type: "data", id: `t${i}`, name: "tool" },
      data: null,
    }))
  const replaced = (parts: Part[]) => {
    const answer = new Answer(turn(), [])
    answer.say({ type: "text", delta: "before" })
    const fits = answer.replace(parts)
    const { chars, turn: now } = answer
    return { fits, chars, kept: now.parts }
  }

  test("is equal to what came, and what was there before is gone", () => {
    for (const parts of [[], text("a\n😀"), tools(3), tools(8_000)])
      expect(replaced(parts)).toMatchObject({ fits: true, kept: parts })
  })

  test("fits down to the last character", () => {
    const frame = charsOf(text(""))
    const exact = text("x".repeat(MAX_ANSWER_CHARS - frame))
    const full = { chars: MAX_ANSWER_CHARS, kept: exact }
    expect(replaced(exact)).toEqual({ fits: true, ...full })
    const over = replaced(text("x".repeat(MAX_ANSWER_CHARS - frame + 1)))
    expect(over).toEqual({ fits: false, ...full })
  })

  test("with too many parts, keeps the first ones that fit, whole", () => {
    const parts = tools(20_000)
    const { fits, chars, kept } = replaced(parts)
    expect([fits, chars]).toEqual([false, charsOf(kept)])
    expect(kept).toEqual(parts.slice(0, kept.length))
    const next = charsOf(parts.slice(0, kept.length + 1))
    expect(next).toBeGreaterThan(MAX_ANSWER_CHARS)
  })

  test("if two texts only fit together, what comes after them does not vanish silently", () => {
    const long = "x".repeat(MAX_ANSWER_CHARS - charsOf(text("")) - 10)
    const parts = [...text(long), ...text("end"), ...tools(1)]
    expect(replaced(parts)).toMatchObject({
      fits: false,
      kept: text(`${long}end`),
    })
  })
})
