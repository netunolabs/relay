import { expect, it, vi } from "vitest"

import { Refused } from "../src/api/client.ts"
import type { Rows } from "../src/api/protocol.ts"
import { LiveRows } from "../src/state/live-rows.ts"

const upTo = (last: number, from = 1) =>
  Array.from({ length: last - from + 1 }, (_, i) => ({ n: from + i }))
const numbers = (list: LiveRows<{ n: number }>) => list.rows.map(({ n }) => n)

/** Keeps the rows on the other side, in pages like those of the server. */
function shelf(max = 5_000) {
  const kept = { rows: upTo(0) }
  const page = vi.fn(async (ask: { before?: number; max: number }) => {
    const older = kept.rows.filter(({ n }) => n < (ask.before ?? Infinity))
    return { rows: older.slice(-ask.max), hasMore: older.length > ask.max }
  })
  const changed = vi.fn()
  const list = new LiveRows<{ n: number }>({ max, page, changed })
  return { kept, page, changed, list }
}

it("reads from the end back to the limit of the list", async () => {
  const { kept, page, list } = shelf(2_500)
  kept.rows = upTo(9_000)
  await list.fill()
  expect(list.rows).toHaveLength(2_500)
  expect(list.rows.at(0)?.n).toBe(6_501)
  expect(page).toHaveBeenCalledTimes(3)
})

it("knows if there are rows older than the ones it read", async () => {
  const { kept, page, list } = shelf(1_000)
  // The cloud cuts the page before the limit: only `hasMore` tells that it did.
  page.mockResolvedValueOnce({ rows: upTo(1_999, 1_001), hasMore: true })
  await list.fill()
  expect(list.hasMore).toBe(true)
  page.mockResolvedValueOnce({ rows: upTo(2_000, 1_500), hasMore: true })
  await list.fill()
  expect([list.rows.length, list.hasMore]).toEqual([1_000, true])
  list.forget()
  kept.rows = upTo(3)
  await list.fill()
  expect(list.hasMore).toBe(false)
  page.mockResolvedValueOnce({ rows: upTo(4, 3), hasMore: true })
  await list.fill()
  expect(list.hasMore).toBe(false)
})

it("a read that stops halfway says that rows are missing, and the next one brings them", async () => {
  const { kept, page, list } = shelf()
  kept.rows = upTo(2_500)
  const down = new Refused({ code: "failed", message: "it went down" })
  page.mockImplementationOnce(page.getMockImplementation() ?? page)
  page.mockRejectedValueOnce(down)
  await list.fill()
  expect([list.rows.length, list.hasMore]).toEqual([1_000, true])
  kept.rows = upTo(2_510)
  await list.fill()
  expect([list.rows.length, list.hasMore]).toEqual([2_510, false])
})

it("drops the old rows when the read does not reach them", async () => {
  const { page, list } = shelf(1_000)
  page.mockResolvedValueOnce({ rows: upTo(10), hasMore: false })
  await list.fill()
  page.mockResolvedValueOnce({ rows: upTo(3_000, 2_100), hasMore: true })
  await list.fill()
  expect(list.rows[0]?.n).toBe(2_100)
  expect(list.hasMore).toBe(true)
})

it("says that it read even when there is nothing", async () => {
  const { list, changed } = shelf()
  expect(list.isRead).toBe(false)
  await list.fill()
  expect(list.isRead).toBe(true)
  expect(changed).toHaveBeenCalled()
})

it("asks again only for what is missing, when a batch is lost", async () => {
  const { kept, page, list } = shelf()
  kept.rows = upTo(1_500)
  await list.fill()
  page.mockClear()
  kept.rows = upTo(1_520)
  list.hear(upTo(1_520, 1_511))
  await vi.waitFor(() => expect(list.rows).toHaveLength(1_520))
  expect(numbers(list)).toEqual(upTo(1_520).map(({ n }) => n))
  expect(page).toHaveBeenCalledTimes(1)
})

it("does not forget what was lost during a read", async () => {
  const { kept, page, list } = shelf()
  kept.rows = upTo(10)
  await list.fill()
  const { promise, resolve } = Promise.withResolvers<Rows<{ n: number }>>()
  page.mockReturnValueOnce(promise)
  list.hear([{ n: 13 }])
  list.hear([{ n: 20 }])
  kept.rows = upTo(20)
  resolve({ rows: upTo(13), hasMore: false })
  await vi.waitFor(() => expect(numbers(list)).toHaveLength(20))
})

it("throws away an answer that was for another start", async () => {
  const { page, list } = shelf()
  const { promise, resolve } = Promise.withResolvers<Rows<{ n: number }>>()
  page.mockReturnValueOnce(promise)
  const old = list.fill()
  list.forget()
  list.hear([{ n: 1 }])
  resolve({ rows: upTo(900), hasMore: false })
  await old
  expect(numbers(list)).toEqual([1])
})

it("tells why the read failed, and recovers on the next one", async () => {
  const { kept, page, list } = shelf()
  kept.rows = upTo(2)
  page.mockRejectedValueOnce(
    new Refused({ code: "failed", message: "it went down" }),
  )
  await list.fill()
  expect(list.error?.message).toBe("it went down")
  expect(list.isRead).toBe(false)
  await list.fill()
  expect(list.error).toBeNull()
  expect(numbers(list)).toEqual([1, 2])
})
