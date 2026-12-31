import { conversationBlock } from "@netunolabs/relay-contract"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { schema } from "../src/postgres/index.ts"
import {
  batchOf,
  CONVERSATION,
  drawing,
  edit,
  post,
} from "../src/testing/fixtures.ts"
import { ADDRESS, openReal, type RealPostgres } from "./real-postgres.ts"

const CHAT = conversationBlock(CONVERSATION)
const AT_ONCE = 8
const TABLES = ["entries", "clients", "agents", "snapshots", "versions"]
const now = Date.now() - 60_000

const roomsOf = (name: string) =>
  Array.from({ length: 30 }, (_, i) => `${name}:${i}`)
const together = <T>(work: () => Promise<T>) =>
  Promise.all(Array.from({ length: AT_ONCE }, work))

describe.skipIf(!ADDRESS)("with several connections at the same time", () => {
  let db: RealPostgres
  beforeAll(async () => {
    db = await openReal(AT_ONCE)
    // Several machines of an app start together.
    await together(() => db.pool.query(schema))
  })
  afterAll(() => db?.close())

  const linesIn = async (table: string, room: string) =>
    (
      await db.pool.query(`select from realtime_${table} where room = $1`, [
        room,
      ])
    ).rowCount

  test("the same batch gets in once, and everyone hears that it is stored", async () => {
    for (const room of roomsOf("batch")) {
      const batch = batchOf(room, CHAT, [post(1, now), post(2, now)])
      const said = await together(() => db.store.append(batch))
      const stored = { outcome: "stored", last: 2 }
      expect(said.map(({ answer }) => answer)).toEqual(said.map(() => stored))
      expect(said.filter(({ fresh }) => fresh.length)).toHaveLength(1)
      expect(await db.store.getMessages(room, CONVERSATION)).toHaveLength(2)
    }
  })

  test("of two batches for the same place, one gets in and the other diverges", async () => {
    for (const room of roomsOf("place")) {
      const said = await Promise.all(
        [now, now + 1].map((at) =>
          db.store.sync(batchOf(room, CHAT, [post(1, at)])),
        ),
      )
      const outcomes = said.map(({ outcome }) => outcome).sort()
      expect(outcomes).toEqual(["diverged", "stored"])
    }
  })

  test("deleting the room during a save leaves nothing behind", async () => {
    for (const room of roomsOf("room")) {
      const { store } = db
      const doc = [edit(1, now), edit(2, now)]
      await store.sync(batchOf(room, "doc", [edit(1, now)]))
      await Promise.all([
        store.sync(batchOf(room, "doc", doc)),
        store.sync(batchOf(room, CHAT, [post(1, now)])),
        store.snapshot(drawing(room, 1)),
        store.deleteRoom(room),
        store.sync(batchOf(room, "conversation:other", [post(1, now)])),
      ])
      for (const table of TABLES)
        expect(await linesIn(table, room), table).toBe(0)
      expect(await store.state({ room, block: CHAT })).toBeNull()
      expect(await store.sync(batchOf(room, "doc", doc))).toMatchObject({
        ...{ outcome: "gone", room: true },
      })
    }
  })

  test("deleting only the doc during a save leaves nothing behind either", async () => {
    for (const room of roomsOf("doc")) {
      const { store } = db
      const doc = [edit(1, now), edit(2, now)]
      await store.sync(batchOf(room, "doc", [edit(1, now)]))
      await Promise.all([
        store.sync(batchOf(room, "doc", doc)),
        store.deleteDoc(room),
        store.snapshot(drawing(room, 1)),
        store.sync(batchOf(room, CHAT, [post(1, now)])),
      ])
      for (const table of ["snapshots", "versions"])
        expect(await linesIn(table, room), table).toBe(0)
      expect(await store.state({ room, block: "doc" })).toBeNull()
      expect(await store.getMessages(room, CONVERSATION)).toHaveLength(1)
    }
  })
})
