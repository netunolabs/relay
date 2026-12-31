import { describe, expect, test } from "vitest"
import { Logbook } from "../../src/inspect/logbook.ts"
import { MAX_LOGS } from "../../src/inspect/protocol.ts"

const line = (fields: object, level = "info") => ({
  ...{ level, message: JSON.stringify(fields) },
})
const measure = (of: string, more: object = {}) =>
  line({ ev: "measure", room: "room", version: "1", of, ...more })

describe("the logs of the Worker", () => {
  test("turn an event into a row, with the room and the rest in the fields", () => {
    const book = new Logbook()
    book.hear(
      line({ ev: "outbox-late", room: "room", block: "doc" }, "warn"),
      7,
    )
    book.hear({ level: "error", message: "Uncaught Error: something" }, 8)
    expect(book.rows({}).rows).toMatchObject([
      {
        ...{ n: 1, at: 7, level: "warn", ev: "outbox-late", room: "room" },
        fields: { block: "doc" },
      },
      { n: 2, level: "error", ev: null, room: null, fields: null },
    ])
    expect(book.rows({ level: "error" }).rows).toHaveLength(1)
    expect(book.rows({ room: "other" }).rows).toEqual([])
  })

  test("add up the metrics by name, for all rooms", () => {
    const book = new Logbook()
    book.hear(measure("sync", { ms: 4, count: 2, outcome: "stored" }))
    book.hear(measure("sync", { ms: 8, count: 1, outcome: "failed", age: 90 }))
    book.hear(measure("sync", { ms: 6, room: "other", outcome: "stored" }))
    book.hear(measure("load", { ms: 1 }))
    expect(book.rows({}).rows).toEqual([])
    expect(book.metrics()).toMatchObject([
      { of: "load", times: 1 },
      {
        ...{ of: "sync", times: 3, count: 3, age: 90 },
        ...{ ms: { mean: 6, most: 8 }, outcomes: { stored: 2, failed: 1 } },
      },
    ])
  })

  test("keep the last ones, and cut a huge message", () => {
    const book = new Logbook()
    for (let i = 0; i < MAX_LOGS + 5; i++)
      book.hear({ level: "log", message: "x".repeat(i ? 1 : 100_000) })
    const { rows, hasMore } = book.rows({ max: 5_000 })
    expect([rows.length, rows[0]?.n, hasMore]).toEqual([MAX_LOGS, 6, false])
    const big = new Logbook()
    big.hear({ level: "log", message: "x".repeat(100_000) })
    expect(big.rows({}).rows[0]?.message.length).toBeLessThan(30_000)
  })
})
