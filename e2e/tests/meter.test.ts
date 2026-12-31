import assert from "node:assert/strict"
import { test } from "node:test"
import { histogram, record } from "../src/api/histogram.ts"
import { type Bucket, BucketMeter, readingOf } from "../src/api/meter.ts"

const FROM = 1_000_000
const TO = FROM + 240_000

/** What the API measured in 10 s, with the entries written at these times. */
function bucket(at: number, lags: Record<number, number>): Bucket {
  const known: Bucket = {
    ...{ at, routes: {}, lags: {}, rows: 1, batches: 1, bytes: 0 },
    ...{ spanMs: 10_000, cpuMs: 1_000, loopMs: 0 },
    pool: { size: 0, waiting: 0 },
  }
  for (const [written, ms] of Object.entries(lags)) {
    const lag = { doc: histogram(), conversations: histogram() }
    record(lag.doc, ms)
    known.lags[Number(written)] = lag
  }
  return known
}

test("an entry counts in the period when it was written, not when it arrived", () => {
  const known = [
    bucket(FROM, { [FROM - 60_000]: 60_000, [FROM]: 2_000 }),
    bucket(TO, { [TO - 10_000]: 9_000, [TO]: 40_000 }),
  ]
  const { lagMs, rows } = readingOf(known, FROM, TO)
  assert.deepEqual([lagMs.doc.count, rows], [2, 1])
  assert.ok(lagMs.doc.max >= 9_000 && lagMs.doc.max < 10_000)
})

test("the API keeps the lag at the time of the write, however late it arrives", () => {
  const meter = new BucketMeter()
  const at = Date.now() - 60_000
  const row = { seq: 1, at, kind: "update", data: "", binds: null }
  meter.stored("doc", [{ ...row, actor: "user:a", by: null }])
  const countIn = (start: number) =>
    meter.read(start, start + 1).lagMs.doc.count
  assert.deepEqual([countIn(at), countIn(Date.now())], [1, 0])
})
