import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { Link, waitOf } from "../src/api/live.ts"
import { sockets } from "./fake-socket.ts"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function linked() {
  const { all, open, last } = sockets()
  const hear = vi.fn()
  const lost = vi.fn()
  const link = new Link({ open, hear, lost })
  link.start()
  return { all, last, hear, lost, link }
}

it("waits longer each time, up to a limit", () => {
  expect([0, 1, 2, 3, 9].map(waitOf)).toEqual([500, 1_000, 2_000, 4_000, 4_000])
})

it("connects again on its own, and waits longer after each failed attempt", () => {
  const { all, last, lost } = linked()
  last().close()
  expect(lost).toHaveBeenLastCalledWith(500)
  vi.advanceTimersByTime(499)
  expect(all).toHaveLength(1)
  vi.advanceTimersByTime(1)
  expect(all).toHaveLength(2)
  last().close()
  expect(lost).toHaveBeenLastCalledWith(1_000)
})

it("starts the wait over after a message", () => {
  const { last, lost } = linked()
  last().close()
  vi.advanceTimersByTime(500)
  last().say({ t: "rooms" })
  last().close()
  expect(lost).toHaveBeenLastCalledWith(500)
})

it("connects right away and only once when hurried", () => {
  const { all, last, link } = linked()
  link.hurry()
  expect(all).toHaveLength(1)
  last().close()
  link.hurry()
  expect(all).toHaveLength(2)
  vi.advanceTimersByTime(10_000)
  expect(all).toHaveLength(2)
})

it("once stopped, does not connect again nor hear what still comes", () => {
  const { all, last, hear, lost, link } = linked()
  link.stop()
  last().say({ t: "rooms" })
  vi.advanceTimersByTime(10_000)
  expect(all).toHaveLength(1)
  expect(last().isClosed).toBe(true)
  expect(hear).not.toHaveBeenCalled()
  expect(lost).not.toHaveBeenCalled()
})

it.each(["{", "null", "7", '{"a":1}'])(
  "ignores what it does not understand: %s",
  (raw) => {
    const { last, hear } = linked()
    last().sayRaw(raw)
    expect(hear).not.toHaveBeenCalled()
  },
)
