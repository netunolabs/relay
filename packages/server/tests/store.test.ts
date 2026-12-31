import { readFile } from "node:fs/promises"
import { conversationBlock, type LogEntry } from "@netunolabs/relay-contract"
import { afterEach, describe, expect, test, vi } from "vitest"
import { postgresStore, type Query, schema } from "../src/postgres/index.ts"
import type { RelayStore } from "../src/store.ts"
import {
  batchOf,
  CONVERSATION,
  drawing,
  edit,
  post,
} from "../src/testing/fixtures.ts"
import { openPostgres, STORES } from "./store.ts"

const ROOM = "note:n1"
const CHAT = conversationBlock(CONVERSATION)
const DAY_MS = 86_400_000
const since = Date.now() - 60_000

const posts = (from: number, to: number, change: Partial<LogEntry> = {}) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    ...post(from + i, since + from + i),
    ...change,
  }))

const say = (store: RelayStore, from: number, to: number, change = {}) =>
  store.sync(batchOf(ROOM, CHAT, posts(from, to, change)))

const seqsOf = (all: { seq: number }[] = []) => all.map(({ seq }) => seq)

afterEach(() => {
  vi.useRealTimers()
})

describe.each(STORES)("%s", (_name, open) => {
  test("says which entries of a batch are new", async () => {
    const store = await open()
    const append = async (from: number, to: number) => {
      const batch = batchOf(ROOM, CHAT, posts(from, to))
      const { answer, fresh } = await store.append(batch)
      return [answer.outcome, seqsOf(fresh)]
    }
    expect(await append(1, 2)).toEqual(["stored", [1, 2]])
    expect(await append(1, 2)).toEqual(["stored", []])
    expect(await append(2, 4)).toEqual(["stored", [3, 4]])
    expect(await append(9, 9)).toEqual(["gap", []])
  })

  test("gives the messages by page, in order", async () => {
    const store = await open()
    await say(store, 1, 5)
    const page = async (at?: { before?: number; max?: number }) =>
      seqsOf(await store.getMessages(ROOM, CONVERSATION, at))
    expect(await page()).toEqual([1, 2, 3, 4, 5])
    expect(await page({ max: 2 })).toEqual([4, 5])
    expect(await page({ before: 4, max: 2 })).toEqual([2, 3])
    expect(await page({ before: 1 })).toEqual([])
    expect(await page({ max: 0 })).toEqual([])
    expect(await store.getMessages(ROOM, "other")).toEqual([])
    const [first] = await store.getMessages(ROOM, CONVERSATION, {
      max: 1,
      before: 2,
    })
    expect(first).toEqual({
      ...{ id: "check-1", seq: 1, actor: "user:check-1", by: null },
      ...{ at: since + 1, status: "done" },
      parts: [{ type: "text", text: "message 1 café 🚀" }],
    })
  })

  test("does not turn an entry of another kind into a message", async () => {
    const store = await open()
    await say(store, 1, 1)
    const note = { ...post(2, since + 2), kind: "note" }
    await store.sync(batchOf(ROOM, CHAT, [note]))
    expect(seqsOf(await store.getMessages(ROOM, CONVERSATION))).toEqual([1])
    const state = await store.state({ room: ROOM, block: CHAT })
    expect(seqsOf(state?.entries)).toEqual([1, 2])
  })

  test("returns the last 50, and the ids of the others", async () => {
    const store = await open()
    await say(store, 1, 60)
    const state = await store.state({ room: ROOM, block: CHAT })
    expect(seqsOf(state?.entries)).toEqual(seqsOf(posts(11, 60)))
    expect(state?.ids).toHaveLength(10)
    expect(state?.ids?.[0]).toEqual(["check-1", 1, "user:check-1"])
  })

  test("returns fewer when the messages are huge, and never none", async () => {
    const store = await open()
    // Two of these fit in the 2,000,000 characters that come back, and three do not.
    const text = "a".repeat(590_000)
    const parts = [{ type: "text", text }]
    const huge = posts(1, 3).map((line, i) => ({
      ...line,
      data: btoa(JSON.stringify({ id: `h${i + 1}`, parts, status: "done" })),
    }))
    await store.sync(batchOf(ROOM, CHAT, huge))
    const first = await store.state({ room: ROOM, block: CHAT })
    expect(seqsOf(first?.entries)).toEqual([2, 3])
    expect(first?.ids?.map(([id]) => id)).toEqual(["h1"])
    const whole = btoa("a".repeat(1_600_000))
    await say(store, 4, 4, { data: whole, kind: "note" })
    const state = await store.state({ room: ROOM, block: CHAT })
    expect(seqsOf(state?.entries)).toEqual([4])
  })

  test("returns the agents of a conversation with it, and takes only a list that fits in the room", async () => {
    const store = await open()
    const agentsOf = async () =>
      (await store.state({ room: ROOM, block: CHAT }))?.agents
    expect(await agentsOf()).toEqual([])
    await store.setConversationAgents(ROOM, CONVERSATION, [
      "agent:a",
      "agent:b",
    ])
    await store.setConversationAgents(ROOM, CONVERSATION, ["agent:c"])
    expect(await agentsOf()).toEqual(["agent:c"])
    for (const wrong of [["user:ana"], ["a", "b", "c", "d"]])
      await expect(
        store.setConversationAgents(ROOM, CONVERSATION, wrong),
      ).rejects.toThrow("agent:<id>")
    expect(await agentsOf()).toEqual(["agent:c"])
  })

  test("deletes the doc, or a conversation, and leaves the rest of the room", async () => {
    const store = await open()
    const draw = () =>
      store.sync(batchOf(ROOM, "doc", [edit(1, since), edit(2, since)]))
    await draw()
    await store.snapshot(drawing(ROOM, 1))
    await say(store, 1, 2)
    await store.deleteDoc(ROOM)
    expect(await store.state({ room: ROOM, block: "doc" })).toBeNull()
    expect(await draw()).toEqual({ outcome: "gone", at: expect.any(Number) })
    expect(await store.snapshot(drawing(ROOM, 1))).toMatchObject({
      outcome: "gone",
    })
    expect(await store.getMessages(ROOM, CONVERSATION)).toHaveLength(2)
    await store.deleteConversation(ROOM, CONVERSATION)
    expect(await store.getMessages(ROOM, CONVERSATION)).toEqual([])
    const other = { room: ROOM, block: "conversation:other" } as const
    expect(await store.state(other)).toMatchObject({ last: 0 })
  })

  test("says when something was deleted, and deleting it again does not change the time", async () => {
    const store = await open()
    expect(await store.deletedAt(ROOM)).toBeNull()
    await store.deleteDoc(ROOM)
    expect(await store.deletedAt(ROOM)).toBeNull()
    expect(await store.deletedAt(ROOM, CHAT)).toBeNull()
    const doc = await store.deletedAt(ROOM, "doc")
    expect(Math.abs((doc ?? 0) - Date.now())).toBeLessThan(10_000)
    await store.deleteRoom(ROOM)
    const at = await store.deletedAt(ROOM)
    expect(at).not.toBeNull()
    await new Promise((done) => setTimeout(done, 5))
    await store.deleteRoom(ROOM)
    expect(await store.deletedAt(ROOM)).toBe(at)
    expect(await store.deletedAt(ROOM, CHAT)).toBe(at)
  })

  test("does not touch another room with a similar name", async () => {
    const store = await open()
    const other = `${ROOM}0`
    for (const room of [ROOM, other])
      await store.sync(batchOf(room, CHAT, posts(1, 1)))
    await store.deleteRoom(ROOM)
    expect(await store.getMessages(other, CONVERSATION)).toHaveLength(1)
  })

  test("leaves out the ids older than 30 days", async () => {
    const store = await open()
    const old = posts(1, 1, { at: since - 31 * DAY_MS })
    const newer = posts(2, 52)
    await store.sync(batchOf(ROOM, CHAT, [...old, ...newer]))
    const state = await store.state({ room: ROOM, block: CHAT })
    expect(state?.ids?.map(([id]) => id)).toEqual(["check-2"])
  })
})

describe("the database", () => {
  test("has the same SQL in the file and in the string, and it can run again", async () => {
    const at = new URL("../src/postgres/schema.sql", import.meta.url)
    expect(schema).toBe(await readFile(at, "utf8"))
    const { db, store } = await openPostgres()
    await say(store, 1, 1)
    await db.exec(schema)
    expect(await store.getMessages(ROOM, CONVERSATION)).toHaveLength(1)
  })

  test("has the prefix of the relay on every table", async () => {
    const { db } = await openPostgres()
    const { rows } = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    )
    expect(rows).toHaveLength(7)
    for (const { tablename } of rows) expect(tablename).toMatch(/^realtime_/)
  })

  test("keeps a version of the doc, once, with the time of its entry", async () => {
    const { db, store } = await openPostgres()
    await store.sync(batchOf(ROOM, "doc", [edit(1, since), edit(2, since)]))
    await store.snapshot(drawing(ROOM, 1))
    for (let i = 0; i < 2; i++)
      await store.snapshot(drawing(ROOM, 2, { version: true }))
    const { rows } = await db.query(
      "select upto, at::float8 as at, text from realtime_versions",
    )
    const { text } = drawing(ROOM, 2)
    expect(rows).toEqual([{ upto: 2, at: since + 2, text }])
  })

  test("gets only rows and plain parameters through the driver", async () => {
    const { store, asked } = await spied()
    await store.sync(batchOf(ROOM, "doc", [edit(1, since)]))
    await store.sync(batchOf(ROOM, "doc", [edit(1, since)]))
    await store.snapshot(drawing(ROOM, 1))
    await store.state({ room: ROOM, block: "doc" })
    await store.setConversationAgents(ROOM, CONVERSATION, ["agent:a"])
    await store.deleteRoom(ROOM)
    const kinds = new Set(asked.flatMap(({ params }) => params).map(kindOf))
    expect([...kinds].sort()).toEqual(["boolean", "number", "string"])
    const named = asked.filter(({ name }) => name).map(({ name }) => name)
    expect(new Set(named)).toEqual(new Set(["realtime_append"]))
  })

  test("without a real transaction does not report as stored what did not get in", async () => {
    const { db, store } = await openPostgres()
    await say(store, 1, 1)
    const query: Query = async (sql, params) =>
      (await db.query(sql, params)).rows
    let isLate = false
    const loose = postgresStore({
      query,
      transaction: (work) =>
        work(async (...ask) => {
          const rows = await query(...ask)
          if (!isLate) await say(store, 2, 3)
          isLate = true
          return rows
        }),
    })
    await expect(say(loose, 1, 5)).rejects.toThrow("`transaction`")
    expect(await say(store, 4, 5)).toEqual({ outcome: "stored", last: 5 })
  })

  test("sends its errors up, and leaves no transaction half done", async () => {
    const { db, store } = await openPostgres()
    await store.sync(batchOf(ROOM, "doc", [edit(1, since)]))
    await db.exec("drop table realtime_versions")
    await expect(store.deleteRoom(ROOM)).rejects.toThrow("realtime_versions")
    expect(await store.state({ room: ROOM, block: "doc" })).toMatchObject({
      last: 1,
    })
  })
})

const kindOf = (value: unknown) => (value === null ? "null" : typeof value)

async function spied() {
  const asked: { sql: string; params: unknown[]; name?: string }[] = []
  const { store } = await openPostgres((sql, params, name) => {
    asked.push({ sql, params, ...(name ? { name } : {}) })
  })
  return { store, asked }
}
