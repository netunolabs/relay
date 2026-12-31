import { describe, expect, it } from "vitest"

import {
  anchorOf,
  endOf,
  indexAfter,
  indexFrom,
  isAtEnd,
  ROW_PX,
  topAt,
  topToShow,
  windowOf,
} from "../src/timeline/window.ts"

const upTo = (last: number, from = 1) =>
  Array.from({ length: last - from + 1 }, (_, i) => ({ n: from + i }))
const height = ROW_PX * 20

describe("the window", () => {
  it("renders only what is visible, with some slack, of a list of 5,000", () => {
    const { from, to } = windowOf({ top: ROW_PX * 2_000, height }, 5_000)
    expect(from).toBeLessThan(2_000)
    expect(to).toBeGreaterThan(2_020)
    expect(to - from).toBeLessThan(60)
  })

  it("does not go past the ends, even when the list shrinks", () => {
    expect(windowOf({ top: 0, height }, 3)).toEqual({ from: 0, to: 3 })
    expect(windowOf({ top: ROW_PX * 900, height }, 5)).toEqual({
      from: 5,
      to: 5,
    })
  })

  it("knows when the scroll is at the end", () => {
    const end = endOf(100, height)
    expect(isAtEnd({ top: end, height }, 100)).toBe(true)
    expect(isAtEnd({ top: end - 1, height }, 100)).toBe(true)
    expect(isAtEnd({ top: end - ROW_PX, height }, 100)).toBe(false)
    expect(isAtEnd({ top: 0, height }, 4)).toBe(true)
  })
})

describe("the visible row", () => {
  it("stays in place when the oldest ones leave the list", () => {
    const before = upTo(1_000)
    const top = ROW_PX * 400 + 9
    const anchor = anchorOf(before, top)
    if (!anchor) throw new Error("the list has rows")
    expect(anchor).toEqual({ n: 401, past: 9 })
    expect(topAt(upTo(1_100, 101), anchor)).toBe(ROW_PX * 300 + 9)
  })

  it("gives way to the oldest one left, if it left the list itself", () => {
    expect(topAt(upTo(600, 501), { n: 40, past: 0 })).toBe(0)
  })

  it("is found by its number, even with a filter that leaves gaps", () => {
    const rows = [{ n: 3 }, { n: 10 }, { n: 11 }, { n: 40 }]
    expect([3, 4, 11, 41].map((n) => indexFrom(rows, n))).toEqual([0, 1, 2, 4])
  })

  it("scrolls the least it can to show whole", () => {
    const sight = { top: ROW_PX * 10, height }
    expect(topToShow(5, sight)).toBe(ROW_PX * 5)
    expect(topToShow(15, sight)).toBe(sight.top)
    expect(topToShow(30, sight)).toBe(ROW_PX * 11)
  })
})

describe("the keys", () => {
  it.each([
    ["ArrowDown", 5, 6],
    ["ArrowUp", 5, 4],
    ["ArrowUp", 0, 0],
    ["ArrowDown", 99, 99],
    ["PageDown", 5, 24],
    ["PageUp", 5, 0],
    ["Home", 50, 0],
    ["End", 50, 99],
  ])("%s goes from %i to %i", (key, from, to) => {
    expect(indexAfter(key, from, 100, height)).toBe(to)
  })

  it("let through what is not for the list, and an empty list", () => {
    expect(indexAfter("a", 5, 100, height)).toBeNull()
    expect(indexAfter("ArrowDown", 0, 0, height)).toBeNull()
  })
})
