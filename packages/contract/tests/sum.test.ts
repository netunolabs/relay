import { describe, expect, test } from "vitest"
import { sumOf } from "../src/index.ts"

type Run = { insert: unknown; attributes?: Record<string, unknown> }

const text = (...runs: Run[]) => ({ toDelta: () => runs })
const block = (
  nodeName: string,
  children: object[],
  attributes: Record<string, unknown> = {},
) => ({ nodeName, getAttributes: () => attributes, toArray: () => children })
const field = (...children: object[]) => ({ toArray: () => children })
const p = (insert: string) => block("paragraph", [text({ insert })])

const sumOfOne = (root: object) => sumOf([["body", root]])

const bold = { bold: true }

describe("a field", () => {
  test("sums the same as an equal one with its text split in another way", () => {
    const base = field(
      block("heading", [text({ insert: "Tide" })], { level: 1, align: "left" }),
      block("paragraph", [
        text({ insert: "one " }, { insert: "two", attributes: bold }),
      ]),
    )
    const other = field(
      block("heading", [text({ insert: "Ti" }, { insert: "de" })], {
        align: "left",
        level: 1,
      }),
      block("paragraph", [
        text(
          { insert: "one " },
          { insert: "tw", attributes: { ...bold } },
          { insert: "o", attributes: { ...bold } },
        ),
      ]),
    )
    expect(sumOfOne(other)).toBe(sumOfOne(base))
  })

  test.each([
    ["one more character", field(p("aa"))],
    ["another block", field(block("heading", [text({ insert: "a" })]))],
    [
      "an attribute",
      field(block("paragraph", [text({ insert: "a" })], { x: 1 })),
    ],
    [
      "formatting",
      field(block("paragraph", [text({ insert: "a", attributes: bold })])),
    ],
    ["an empty block after it", field(p("a"), block("paragraph", []))],
    [
      "the text outside the block",
      field(block("paragraph", []), text({ insert: "a" })),
    ],
  ])("with %s sums to something else", (_, other) => {
    expect(sumOfOne(other)).not.toBe(sumOfOne(field(p("a"))))
  })

  test("with two characters swapped sums to something else", () => {
    expect(sumOfOne(field(p("hmo")))).not.toBe(sumOfOne(field(p("hom"))))
  })

  test("with a huge list in a mark writes it only once, however many runs there are", () => {
    let written = 0
    const huge = { toJSON: () => ++written && [1, 2, 3] }
    const run = (insert: string) => ({ insert, attributes: { huge } })
    const runs = Array.from({ length: 50 }, (_, i) => run(String(i % 10)))
    sumOfOne(field(block("p", [text(...runs)])))
    expect(written).toBe(1)
  })

  test("with a value that JSON cannot write does not crash the sum", () => {
    const odd = field(block("p", [], { big: 10n, none: undefined }))
    expect(sumOfOne(odd)).toMatch(/^[0-9a-z]+\.[0-9a-z]+$/)
  })
})

describe("several fields", () => {
  const [title, body, aside] = [
    field(p("Tide")),
    field(p("one")),
    field(p("2")),
  ]

  test("sum the same in any order: each tab opened them in its own", () => {
    const roots = { title, body, "card:10": aside, "card:9": aside }
    const entries = Object.entries(roots)
    const sum = sumOf(entries)
    expect(sumOf(entries.toReversed())).toBe(sum)
    expect(sumOf(new Map([...entries.slice(2), ...entries]))).toBe(sum)
  })

  test("sum the same with one that nobody wrote in, or without it", () => {
    const sum = sumOf([["body", body]])
    const blank = field()
    expect(sumOf(Object.entries({ aside: blank, body, title: blank }))).toBe(
      sum,
    )
    expect(sumOf([["title", blank]])).toBe(sumOf([]))
    expect(sumOf([])).not.toBe(sum)
  })

  test("count one that started with a single block, even with no characters", () => {
    const seeded = field(block("paragraph", [text()]))
    const roots = Object.entries({ body, title: seeded })
    expect(sumOf(roots)).not.toBe(sumOf([["body", body]]))
  })

  test("with the content of one in the other sum to something else", () => {
    const sums = [
      { title, body },
      { title: body, body: title },
      { title: field(p("Tide"), p("one")) },
      { body: field(p("Tide"), p("one")) },
      { title: field(p("Tide"), p("one")), body: field() },
      { aside: title, body },
      { body },
    ].map((roots) => sumOf(Object.entries(roots)))
    expect(sums[4]).toBe(sums[2])
    expect(new Set(sums).size).toBe(sums.length - 1)
  })
})
