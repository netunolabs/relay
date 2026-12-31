import { describe, expect, it } from "vitest"

import { hasGap, join } from "../src/state/rows.ts"

const rows = (...ns: number[]) => ns.map((n) => ({ n, text: `row ${n}` }))
const numbers = (list: readonly { n: number }[]) => list.map(({ n }) => n)

describe("joining what arrives", () => {
  it("puts the new rows at the end, and keeps only the last ones", () => {
    expect(numbers(join(rows(1, 2, 3), rows(4, 5), 3))).toEqual([3, 4, 5])
  })

  it("fits in the old rows that came after the new ones", () => {
    expect(numbers(join(rows(8, 9), rows(5, 6, 7), 10))).toEqual([
      5, 6, 7, 8, 9,
    ])
  })

  it("replaces a row that comes again with the same number", () => {
    const joined = join(rows(1, 2, 3), [{ n: 2, text: "answered" }], 10)
    expect(joined.map(({ text }) => text)).toEqual([
      "row 1",
      "answered",
      "row 3",
    ])
  })

  it("returns the same list if nothing arrived, so that the screen does not paint again", () => {
    const before = rows(1, 2)
    expect(join(before, [], 10)).toBe(before)
  })

  it("handles a batch that is out of order or repeated", () => {
    expect(numbers(join(rows(1), rows(3, 2, 3), 10))).toEqual([1, 2, 3])
  })
})

describe("noticing what was lost on the way", () => {
  it.each([
    [3, [4, 5], false],
    [3, [5], true],
    [3, [4, 6], true],
    [3, [2, 3], false],
    [0, [1], false],
    [3, [], false],
  ])("after %i, %j has a gap: %s", (last, ns, expected) => {
    expect(hasGap(last, rows(...ns))).toBe(expected)
  })
})
