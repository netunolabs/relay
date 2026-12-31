import { evictDurableObject } from "cloudflare:test"
import { DOC, toBase64 } from "@netunolabs/relay-contract"
import { describe, expect, test } from "vitest"
import { room } from "../harness.ts"
import { archiveOf, edit, inArchive, keptOf, line, store } from "./shelf.ts"

const snapshotAt = (
  upto: number,
  data = btoa(`up to ${upto}`),
  editor = 0,
) => ({
  ...{ upto, data, editor },
})
const STORED = { outcome: "stored" }
const edits = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) =>
    edit(from + i, 100 + from + i),
  )

async function withEdits(count: number) {
  const name = room()
  await store(name, edits(1, count), DOC)
  return { name, archive: archiveOf(name) }
}

describe("the snapshot", () => {
  test("takes out the entries it covers, and the doc comes back from it with the ones left", async () => {
    const { name, archive } = await withEdits(5)
    expect(await archive.snapshot(snapshotAt(3, undefined, 2))).toEqual(STORED)
    await evictDurableObject(archive)
    expect(await archive.state(DOC)).toEqual({
      last: 5,
      snapshot: snapshotAt(3, undefined, 2),
      entries: edits(4, 5),
      clients: [101, 102, 103, 104, 105].map((c) => [c, "user:ana"]),
    })
    expect(await store(name, edits(6, 6), DOC)).toEqual({ ...STORED, last: 6 })
  })

  test("with everything pruned, the number of the last one stays the same", async () => {
    const { name, archive } = await withEdits(3)
    await archive.snapshot(snapshotAt(3))
    expect(await archive.state(DOC)).toMatchObject({ last: 3, entries: [] })
    expect(await store(name, edits(5, 5), DOC)).toEqual({
      ...{ outcome: "gap", last: 3 },
    })
    expect(await store(name, edits(4, 4), DOC)).toEqual({ ...STORED, last: 4 })
  })

  test("ahead of the entries is refused, and an older one does not take the place of the new one", async () => {
    const { name, archive } = await withEdits(4)
    expect(await archive.snapshot(snapshotAt(5))).toBeNull()
    expect(await archive.snapshot(snapshotAt(3))).toEqual(STORED)
    expect(await archive.snapshot(snapshotAt(2))).toEqual(STORED)
    expect((await keptOf(name, DOC)).snapshot).toEqual(snapshotAt(3))
    expect(await archive.snapshot(snapshotAt(4))).toEqual(STORED)
    expect(await keptOf(name, DOC)).toMatchObject({
      ...{ last: 4, rows: [], snapshot: snapshotAt(4) },
    })
  })

  test("when large, goes in pieces of up to 1 MB and comes back equal; the next one leaves no leftover", async () => {
    const { name, archive } = await withEdits(2)
    const bytes = Uint8Array.from({ length: 2_500_001 }, (_, i) => i % 251)
    const big = snapshotAt(1, toBase64(bytes))
    await archive.snapshot(big)
    const sizes = () =>
      inArchive(name, ({ storage }) =>
        storage.sql
          .exec<{ n: number }>(
            "SELECT length(data) AS n FROM snapshot ORDER BY part",
          )
          .toArray()
          .map(({ n }) => n),
      )
    expect(await sizes()).toEqual([999_999, 999_999, 500_003])
    const state = await archive.state(DOC)
    expect(state?.snapshot?.data === big.data).toBe(true)
    await archive.snapshot(snapshotAt(2))
    expect(await sizes()).toHaveLength(1)
  })

  test("when empty is a snapshot too", async () => {
    const { archive } = await withEdits(1)
    await archive.snapshot(snapshotAt(1, ""))
    expect((await archive.state(DOC))?.snapshot).toEqual(snapshotAt(1, ""))
  })
})

test("a pruned entry that comes back is a divergence, even when equal to the one that left", async () => {
  const { name, archive } = await withEdits(4)
  await archive.snapshot(snapshotAt(3))
  expect(await store(name, edits(3, 5), DOC)).toEqual({
    ...{ outcome: "diverged", last: 4 },
  })
  expect(await store(name, edits(4, 5), DOC)).toEqual({ ...STORED, last: 5 })
})

test("the first to use a clientID is its owner, also after the prune", async () => {
  const name = room()
  const first = [edit(1, 7, "user:ana"), edit(2, 7, "user:eve")]
  await store(name, first, DOC)
  await archiveOf(name).snapshot(snapshotAt(2))
  await store(name, [edit(3, 7, "user:eve"), edit(4, 8, "user:eve")], DOC)
  expect((await archiveOf(name).state(DOC))?.clients).toEqual([
    [7, "user:ana"],
    [8, "user:eve"],
  ])
})

test("the prune of the doc does not touch the conversations", async () => {
  const { name, archive } = await withEdits(3)
  await store(name, [line(1), line(2)])
  await archive.snapshot(snapshotAt(3))
  expect((await keptOf(name)).rows).toEqual([line(1), line(2)])
})
