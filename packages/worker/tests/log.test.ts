import { describe, expect, test } from "vitest"
import { createLog, Log } from "../src/room/log.ts"
import { Meta, type Notes } from "../src/room/meta.ts"
import { inside, room } from "./harness.ts"

const ANA = { sub: "user:ana" }

/** A log alone, without the room around it. */
const alone = <T>(
  work: (log: Log, open: (n?: number) => Log, notes: Notes) => T,
) =>
  inside(room(), (sql): T => {
    const meta = new Meta(sql)
    meta.migrate({ blocks: [createLog] })
    const open = (n = 1) => {
      const log = new Log(sql, meta.of(n), n)
      log.restore()
      return log
    }
    return work(open(), open, meta.of(1))
  })

function fill(log: Log, rows: number, data = "0123456789") {
  for (let i = 0; i < rows; i++) log.append("line", ANA, data)
}
const seqs = (log: Log) => log.after(0, 1_000, Infinity).map((e) => e.seq)

describe("the prune of the log", () => {
  test("deletes the oldest little by little, and says when it is done", () =>
    alone((log) => {
      fill(log, 25)
      expect(log.prune(18, 10)).toBe(true)
      expect(seqs(log)[0]).toBe(11)
      expect(log.prune(18, 10)).toBe(false)
      expect(seqs(log)).toEqual([19, 20, 21, 22, 23, 24, 25])
      expect(log.prune(18, 10)).toBe(false)
      expect(seqs(log)).toHaveLength(7)
    }))

  test("when it leaves the log empty, the numbering and the count of the day do not go back", () =>
    alone((log, open) => {
      fill(log, 5)
      log.save(5)
      expect(log.prune(5, 10)).toBe(false)
      expect(seqs(log)).toEqual([])
      const again = open()
      expect(again.restore()).toBe(5)
      expect([again.seq, again.spentToday()]).toEqual([5, 50])
      fill(again, 1)
      expect(seqs(again)).toEqual([6])
    }))
})

test("an older version kept the last entry the API confirmed apart: it counts until the next delivery", () =>
  alone((log, open, notes) => {
    fill(log, 5)
    notes.set("acked", 3)
    notes.set("spent", "[0,0,3]")
    expect(open().restore()).toBe(3)
    log.save(5)
    expect(open().restore()).toBe(5)
  }))

// They all share the same table: a wrong bound would read, or delete, what belongs to a neighbor.
describe("the log of a block", () => {
  test("numbers on its own, and only sees its own entries", () =>
    alone((one, open) => {
      const [before, after] = [open(0), open(2)]
      fill(before, 2)
      fill(one, 3)
      fill(after, 4)
      fill(one, 1, "a fourth")
      const seen = (log: Log) => [
        seqs(log),
        log.last(50).map((e) => e.seq),
        log.bytesAfter(0),
        [...log.dataAfter(0, "line")].length,
        log.lastBySomeone(0, "line")?.seq,
        [log.seq, log.spentToday()],
      ]
      expect(seen(before)).toEqual([[1, 2], [1, 2], 20, 2, 2, [2, 20]])
      const own = [1, 2, 3, 4]
      expect(seen(one)).toEqual([own, own, 38, 4, 4, [4, 38]])
      expect(seen(after)).toEqual([own, own, 40, 4, 4, [4, 40]])
      expect(seen(open(1))).toEqual(seen(one))
      expect(one.oldestAfter(4)).toBeNull()
      expect(one.lastBySomeone(4, "line")).toBeNull()
    }))

  test("pruned or deleted, takes nothing from the others", () =>
    alone((one, open) => {
      const [before, after] = [open(0), open(2)]
      for (const log of [before, one, after]) fill(log, 3)
      expect(one.prune(2, 10)).toBe(false)
      expect([before, one, after].map(seqs)).toEqual([
        [1, 2, 3],
        [3],
        [1, 2, 3],
      ])
      one.clear()
      expect([before, one, after].map(seqs)).toEqual([[1, 2, 3], [], [1, 2, 3]])
      expect(one.seq).toBe(0)
    }))
})

describe("the last entries", () => {
  test("come in order, up to the number asked for", () =>
    alone((log) => {
      expect(log.last(3)).toEqual([])
      fill(log, 5)
      expect(log.last(3).map((e) => e.seq)).toEqual([3, 4, 5])
      expect(log.last(50).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
    }))

  test("stop before going over the limit in bytes, but the newest always goes", () =>
    alone((log) => {
      fill(log, 5)
      const upTo = (bytes: number) => log.last(50, bytes).map((e) => e.seq)
      expect(upTo(30)).toEqual([3, 4, 5])
      expect(upTo(29)).toEqual([4, 5])
      expect(upTo(1)).toEqual([5])
    }))
})

test("the size of what comes after an entry is in bytes, and not in characters", () =>
  alone((log) => {
    expect(log.bytesAfter(0)).toBe(0)
    fill(log, 1, "pâté")
    fill(log, 2)
    expect([0, 1, 3].map((seq) => log.bytesAfter(seq))).toEqual([26, 20, 0])
  }))

test("the count goes back to where it was, even that of the day", () =>
  alone((log) => {
    fill(log, 2)
    const back = log.mark()
    fill(log, 3)
    expect([log.seq, log.spentToday()]).toEqual([5, 50])
    back()
    expect([log.seq, log.spentToday()]).toEqual([2, 20])
  }))
