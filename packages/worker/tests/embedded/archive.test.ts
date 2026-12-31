import { evictDurableObject } from "cloudflare:test"
import {
  type Block,
  conversationBlock,
  DOC,
  type LogEntry,
} from "@netunolabs/relay-contract"
import { afterEach, describe, expect, test, vi } from "vitest"
import { Lines } from "../../src/archive/lines.ts"
import { CHAT, CHAT_BLOCK, room } from "../harness.ts"
import { shapeOf } from "../schema.ts"
import {
  archiveOf,
  edit,
  inArchive,
  keptOf,
  line,
  lines,
  store,
  tablesOf,
} from "./shelf.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const DAY = 86_400_000
const stored = (last: number) => ({ outcome: "stored", last })
const stateOf = (name: string, block: Block = CHAT_BLOCK) =>
  archiveOf(name).state(block)
const seqsOf = (entries: LogEntry[] = []) => entries.map((e) => e.seq)

describe("what arrives", () => {
  test("stays the same, in order, and a block never used comes back empty without creating anything", async () => {
    const name = room()
    expect(await stateOf(name)).toEqual({
      ...{ last: 0, snapshot: null, entries: [], clients: [] },
    })
    expect(await tablesOf(name)).toEqual([])
    const agent = line(2, { actor: "agent:writer", by: "user:ana" })
    expect(await store(name, [line(1), agent])).toEqual(stored(2))
    await evictDurableObject(archiveOf(name))
    expect(await stateOf(name)).toEqual({
      ...{ last: 2, snapshot: null, clients: [], ids: [], agents: [] },
      entries: [line(1), agent],
    })
  })

  test("when repeated, in whole or in part, does not get in again", async () => {
    const name = room()
    await store(name, lines(1, 3))
    expect(await store(name, lines(1, 2))).toEqual(stored(3))
    expect(await store(name, lines(3, 4))).toEqual(stored(4))
    expect((await stateOf(name))?.entries).toEqual(lines(1, 4))
  })

  test("with a gap before it, answers gap with the last one it has, and nothing gets in", async () => {
    const name = room()
    await store(name, [line(1)])
    expect(await store(name, [line(3)])).toEqual({ outcome: "gap", last: 1 })
    expect((await stateOf(name))?.entries).toEqual([line(1)])
  })

  test.each([
    ["time", { at: 1 }],
    ["author", { actor: "user:eve" }],
  ])(
    "with the same number and another %s, answers diverged, and nothing gets in",
    async (_, change) => {
      const name = room()
      await store(name, lines(1, 2))
      const other = [line(2, change), line(3)]
      expect(await store(name, other)).toEqual({ outcome: "diverged", last: 2 })
      expect((await stateOf(name))?.entries).toEqual(lines(1, 2))
    },
  )

  test("that fails midway does not leave half", async () => {
    const name = room()
    const insert = Lines.prototype.insert
    vi.spyOn(Lines.prototype, "insert").mockImplementation(function (
      this: Lines,
      block,
      entry,
    ) {
      if (entry.seq === 3) throw new Error("debug fault")
      insert.call(this, block, entry)
    })
    await expect(store(name, lines(1, 4))).rejects.toThrow("debug fault")
    expect(await keptOf(name)).toMatchObject({ last: 0, rows: [] })
    vi.restoreAllMocks()
    expect(await store(name, lines(1, 4))).toEqual(stored(4))
  })

  test("does not mix with that of another block, or of another room", async () => {
    const [name, other] = [room(), room()]
    const blocks = [DOC, CHAT_BLOCK, conversationBlock("other")] as const
    for (const [i, block] of blocks.entries())
      expect(await store(name, lines(1, i + 1), block)).toEqual(stored(i + 1))
    for (const [i, block] of blocks.entries()) {
      expect((await stateOf(name, block))?.last).toBe(i + 1)
      expect(await stateOf(other, block)).toMatchObject({ last: 0 })
    }
  })
})

describe("a conversation coming back", () => {
  const old = (seq: number) => line(seq, { at: Date.now() - 31 * DAY })

  test("brings the last 50, and only the ids of the others that may still be repeated", async () => {
    const name = room()
    await store(name, [old(1), ...lines(2, 60)])
    const state = await stateOf(name)
    expect(seqsOf(state?.entries)).toEqual(seqsOf(lines(11, 60)))
    expect(state?.last).toBe(60)
    expect(state?.ids).toEqual(
      lines(2, 10).map(({ seq }) => [`m${seq}`, seq, "user:ana"]),
    )
  })

  test("with too many messages in the month, brings only the ids of the last 10 thousand", async () => {
    const name = room()
    await store(name, lines(1, 1))
    await inArchive(name, ({ storage }) =>
      storage.sql.exec(
        `WITH RECURSIVE n (seq) AS (SELECT 2 UNION ALL SELECT seq + 1 FROM n WHERE seq < 10100)
        INSERT INTO lines (block, seq, kind, actor, at, message, data)
        SELECT ?, seq, 'message', 'user:ana', ?, 'm' || seq, x'7b7d' FROM n`,
        CHAT_BLOCK,
        Date.now(),
      ),
    )
    const { last, ids = [] } = (await stateOf(name)) ?? {}
    expect([last, ids.length]).toEqual([10_100, 10_000])
    expect([ids[0], ids.at(-1)]).toEqual([
      ["m51", 51, "user:ana"],
      ["m10050", 10_050, "user:ana"],
    ])
  })

  test("stops before the 50 at the limit of characters, and the newest always goes", async () => {
    const name = room()
    const long = (seq: number, chars: number) =>
      line(seq, {}, "x".repeat(chars))
    await store(name, [long(1, 700_000), long(2, 700_000), long(3, 700_000)])
    expect(seqsOf((await stateOf(name))?.entries)).toEqual([2, 3])
    await store(name, [long(4, 1_600_000)])
    const state = await stateOf(name)
    expect(seqsOf(state?.entries)).toEqual([4])
    expect(state?.ids).toHaveLength(3)
  })

  test("brings its own agents, which are not those of another one", async () => {
    const name = room()
    const archive = archiveOf(name)
    await archive.setAgents(CHAT, ["agent:a", "agent:b"])
    await archive.setAgents("other", ["agent:c"])
    await archive.setAgents(CHAT, ["agent:b"])
    expect(await stateOf(name)).toMatchObject({ last: 0, agents: ["agent:b"] })
  })
})

describe("the old messages", () => {
  const seqs = async (...args: [number?, number?]) =>
    seqsOf(await archiveOf(name).messages(CHAT, ...args))
  let name = ""

  test("come out from back to front, in order, and only them", async () => {
    name = room()
    const other = line(3, { kind: "something else", data: btoa("?") })
    await store(name, [...lines(1, 2), other, ...lines(4, 60)])
    expect(await seqs(undefined, 3)).toEqual([58, 59, 60])
    expect(await seqs(5, 3)).toEqual([1, 2, 4])
    expect(await seqs(1)).toEqual([])
    expect(await seqs()).toHaveLength(50)
  })

  test("of a conversation that nobody used are none", async () => {
    name = room()
    expect(await seqs()).toEqual([])
    expect(await tablesOf(name)).toEqual([])
  })
})

describe("what was deleted", () => {
  const T1 = Date.now() - 1_000

  test("a block answers gone forever, with the time of the first delete", async () => {
    const name = room()
    const archive = archiveOf(name)
    await store(name, [edit(1, 7)], DOC)
    await store(name, lines(1, 2))
    await archive.setAgents(CHAT, ["agent:a"])
    await archive.erase(T1, CHAT_BLOCK)
    await archive.erase(T1 + 500, CHAT_BLOCK)
    await archive.setAgents(CHAT, ["agent:b"])
    const gone = { outcome: "gone", at: T1 }
    expect(await stateOf(name)).toBeNull()
    expect(await store(name, lines(1, 3))).toEqual(gone)
    expect(await archive.messages(CHAT)).toEqual([])
    expect(await keptOf(name)).toEqual({
      ...{ last: 0, rows: [], snapshot: null, clients: [], agents: [], gone },
    })
    expect(await stateOf(name, DOC)).toMatchObject({ last: 1 })
  })

  test("the doc also loses the snapshot and the owners of the clientIDs", async () => {
    const name = room()
    const archive = archiveOf(name)
    await store(name, [edit(1, 7), edit(2, 8)], DOC)
    await archive.snapshot({ upto: 1, data: btoa("one"), editor: 0 })
    await archive.erase(T1, DOC)
    const gone = { outcome: "gone", at: T1 }
    const late = { upto: 2, data: btoa("two"), editor: 0 }
    expect(await archive.snapshot(late)).toEqual(gone)
    expect(await stateOf(name, DOC)).toBeNull()
    expect(await keptOf(name, DOC)).toMatchObject({
      ...{ last: 0, rows: [], snapshot: null, clients: [], gone },
    })
  })

  test("the whole room applies to every block, even those that never existed", async () => {
    const name = room()
    const archive = archiveOf(name)
    await store(name, [edit(1, 7)], DOC)
    await archive.erase(T1 - 500, CHAT_BLOCK)
    await archive.erase(T1)
    await archive.erase(T1 + 500)
    const gone = { outcome: "gone", at: T1, room: true }
    for (const block of [DOC, CHAT_BLOCK, conversationBlock("new")] as const) {
      expect(await stateOf(name, block)).toBeNull()
      expect(await store(name, lines(1, 1), block)).toEqual(gone)
      expect((await keptOf(name, block)).gone).toEqual(gone)
    }
    await evictDurableObject(archive)
    expect(await stateOf(name)).toBeNull()
  })

  test("a room that nobody used is deleted too, and is not created later", async () => {
    const name = room()
    await archiveOf(name).erase(T1)
    expect(await store(name, lines(1, 1))).toMatchObject({ outcome: "gone" })
  })
})

// Frozen: a step that already ran on an archive is not rewritten, it only gets another one after
// it.
test("the tables are those of the first version", async () => {
  const name = room()
  await store(name, lines(1, 1))
  expect(await inArchive(name, ({ storage }) => shapeOf(storage.sql))).toEqual([
    "CREATE TABLE blocks (block TEXT PRIMARY KEY, agents TEXT NOT NULL DEFAULT '[]', erased_at INTEGER) WITHOUT ROWID",
    "CREATE TABLE clients (block TEXT NOT NULL, client INTEGER NOT NULL, actor TEXT NOT NULL, PRIMARY KEY (block, client)) WITHOUT ROWID",
    "CREATE TABLE lines (block TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, by_actor TEXT, at INTEGER NOT NULL, binds TEXT, message TEXT, data BLOB NOT NULL, PRIMARY KEY (block, seq)) WITHOUT ROWID",
    "CREATE TABLE meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID",
    "CREATE TABLE snapshot (part INTEGER PRIMARY KEY, upto INTEGER NOT NULL, editor INTEGER NOT NULL, data BLOB NOT NULL)",
  ])
})
