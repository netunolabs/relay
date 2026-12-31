import { evictDurableObject } from "cloudflare:test"
import { Close, type LogEntry, toBase64 } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Meta, type Migration } from "../src/room/meta.ts"
import { Tab } from "./conversation-peer.ts"
import {
  CHAT_BLOCK,
  type FakeApi,
  info,
  inside,
  kick,
  mockApi,
  Peer,
  refusal,
  room,
  saidIn,
  sayAs,
  stubOf,
  textPartsOf,
  ticket,
  until,
  wait,
} from "./harness.ts"
import { lay, VERSIONS, versionsOf } from "./schema.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const migrate = Meta.prototype.migrate

/** The live code now has these extra migrations in each list. */
const deploy = (extra: Record<string, readonly Migration[]>) =>
  vi.spyOn(Meta.prototype, "migrate").mockImplementation(function (
    this: Meta,
    lists,
  ) {
    const longer = Object.entries(lists).map(([name, steps]) => [
      name,
      [...steps, ...(extra[name] ?? [])],
    ])
    migrate.call(this, Object.fromEntries(longer))
  })

const OLD = {}
const NEW = {
  conversation: [
    (sql: SqlStorage) => {
      sql.exec(
        "ALTER TABLE messages ADD COLUMN note TEXT NOT NULL DEFAULT 'old'",
      )
    },
  ],
}

const tables = (name: string) =>
  inside(name, (sql) =>
    sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .toArray()
      .map((t) => t.name)
      .filter((t) => !/^(_cf|sqlite)/.test(t)),
  )
const schema = (name: string) => inside(name, versionsOf)
const delivered = (name: string) =>
  until(async () => {
    const { seq, pending } = await info(name)
    return seq > 0 && pending === 0
  }, "delivered")

describe("the migrations", () => {
  const add =
    (table: string): Migration =>
    (sql) => {
      sql.exec(`CREATE TABLE ${table} (id INTEGER)`)
    }

  test("each list runs once, and after that only what it gained", async () => {
    const name = room()
    const [a, b, c] = [vi.fn(add("a")), vi.fn(add("b")), vi.fn(add("c"))]
    await inside(name, (sql) => {
      const meta = new Meta(sql)
      expect(meta.exists).toBe(false)
      meta.migrate({ room: [a], kind: [] })
      expect(meta.exists).toBe(true)
      meta.migrate({ room: [a], kind: [b] })
      meta.migrate({ room: [a, c], kind: [b] })
      meta.migrate({ room: [a, c], kind: [b] })
    })
    expect([a, b, c].map((step) => step.mock.calls.length)).toEqual([1, 1, 1])
    expect(await schema(name)).toEqual({ "schema:room": 2, "schema:kind": 1 })
    expect(await tables(name)).toEqual(["a", "b", "c", "meta"])
  })

  test("with a schema newer than the code, touches nothing", async () => {
    const name = room()
    const [a, b] = [vi.fn(add("a")), vi.fn(add("b"))]
    await inside(name, (sql) => {
      const meta = new Meta(sql)
      meta.migrate({ room: [a, b] })
      meta.migrate({ room: [a] })
      expect(meta.get("schema:room", 0)).toBe(2)
      meta.migrate({ room: [a, b] })
    })
    expect([a, b].map((step) => step.mock.calls.length)).toEqual([1, 1])
  })

  test("one that fails leaves nothing halfway in the room", async () => {
    const name = room()
    const broken: Migration = (sql) => {
      add("extra")(sql)
      throw new Error("invalid migration")
    }
    deploy({ blocks: [add("middle")], conversation: [broken] })
    const failed = async () => {
      const res = await kick(name, "user:eve")
      return [res.status, await res.json()]
    }
    const incomplete = [502, { code: "incomplete", failed: [name] }]
    expect(await failed()).toEqual(incomplete)
    expect(await tables(name)).toEqual([])
    expect(await failed()).toEqual(incomplete)

    deploy(OLD)
    expect((await failed())[0]).toBe(200)
    expect(await schema(name)).toEqual(VERSIONS)
    const ana = await Peer.open(name, "user:ana")
    ana.say("continue")
    await ana.heard("continue")
  })

  test("one that fails on waking closes the door, and what the room had stays in place", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("stays")
    await delivered(name)
    const before = [await tables(name), await schema(name)]
    const broken: Migration = (sql) => {
      add("extra")(sql)
      throw new Error("debug abort")
    }
    deploy({ blocks: [add("middle")], conversation: [broken] })
    await evictDurableObject(stubOf(name))
    const token = await ticket(name, "user:bruno")
    expect(await refusal(name, token)).toEqual({
      ...{ code: Close.unavailable, reason: "room unavailable" },
    })
    deploy(OLD)
    const bruno = await Peer.open(name, "user:bruno")
    expect(bruno.texts).toEqual(["stays"])
    expect([await tables(name), await schema(name)]).toEqual(before)
  })
})

describe("a room created by the previous version", () => {
  /** Two messages from Ana, only the first already delivered, and Eve kicked just now. */
  async function build(name: string) {
    const [first, second] = [good(1), good(2)]
    await inside(name, (sql) => {
      lay(sql, name, { notes: { "1.acked": 1 } })
      sql.exec("INSERT INTO blocks VALUES (1, ?)", CHAT_BLOCK)
      for (const { seq, at, data } of [first, second]) {
        const row = "INSERT INTO log (id, kind, actor, at, data) VALUES"
        const line = `${row} (?, 'message', 'user:ana', ?, ?)`
        const { buffer } = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        sql.exec(line, 2 ** 32 + seq, at, buffer)
        const said = "INSERT INTO messages VALUES (1, ?, ?, 'user:ana')"
        sql.exec(said, `id-${seq}`, seq)
      }
      sql.exec("INSERT INTO kicks VALUES ('user:eve', ?)", Date.now())
    })
    api.fill(name, CHAT_BLOCK, [first])
    await evictDurableObject(stubOf(name))
  }

  test("wakes in the new version with the text, the kick and the pending delivery", async () => {
    const name = room()
    const old = await ticket(name, "user:eve")
    await build(name)
    deploy(NEW)
    expect(await refusal(name, old)).toMatchObject({ code: Close.kicked })
    const bruno = await Peer.open(name, "user:bruno")
    expect(bruno.texts).toEqual(["t1", "t2"])
    expect(api.asked).toEqual([])
    expect(await schema(name)).toEqual({
      ...VERSIONS,
      "schema:conversation": 2,
    })
    expect(await (await sayAs(name, "from the agent")).json()).toEqual({
      seq: 3,
    })
    const ana = await Peer.open(name, "user:ana")
    ana.say("t1", "id-1")
    bruno.say("!")
    await bruno.heard("!")
    await delivered(name)
    expect(api.log(name).map((e) => [e.seq, e.actor, e.by])).toEqual([
      [1, "user:ana", null],
      [2, "user:ana", null],
      [3, "agent:writer", "user:ana"],
      [4, "user:bruno", null],
    ])
    await evictDurableObject(stubOf(name))
    const carla = await Peer.open(name, "user:carla")
    expect(carla.texts).toEqual(["t1", "t2", "from the agent", "!"])
  })

  test("goes back to the old one in a rollback, and later to the new one, without losing anything", async () => {
    const name = room()
    await build(name)
    deploy(NEW)
    const ana = await Peer.open(name, "user:ana")
    for (const [i, version] of [OLD, NEW, OLD].entries()) {
      await evictDurableObject(stubOf(name))
      deploy(version)
      ana.say(`back ${i}`)
      await ana.heard(`back ${i}`)
      expect(await schema(name)).toMatchObject({ "schema:conversation": 2 })
    }
    await delivered(name)
    expect(ana.closed).toBeNull()
    expect(api.texts(name)).toEqual([
      ...["t1", "t2", "back 0", "back 1", "back 2"],
    ])
  })
})

const encoded = (text: string) => toBase64(new TextEncoder().encode(text))

const good = (seq: number): LogEntry => ({
  ...{ seq, kind: "message", actor: "user:ana", by: null, binds: null },
  at: Date.now() - 1_000,
  data: encoded(
    JSON.stringify({
      ...{ id: `id-${seq}`, parts: textPartsOf(`t${seq}`), status: "done" },
    }),
  ),
})

describe("a state that does not get in whole", () => {
  const bad = {
    "with invalid base64": { ...good(2), data: "!!!" },
    "with an entry that cannot be read": { ...good(2), data: encoded("{") },
    "with a repeated number": { ...good(1), at: 1 },
    "without the time": { ...good(2), at: undefined as unknown as number },
  }
  const FAILED = { blocks: 0, log: 0, messages: 0, notes: 0 }

  /** What the load left of the conversation on the room's disk. */
  const kept = (name: string) =>
    inside(name, (sql) => {
      const count = (from: string) =>
        sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${from}`).one().n
      return {
        ...{ blocks: count("blocks"), log: count("log") },
        messages: count("messages"),
        notes: count("meta WHERE k GLOB '[0-9]*'"),
      }
    })

  async function askFor(tab: Tab, answer: "shut" | "conversation") {
    const { length } = tab.of(answer)
    tab.send({ t: "open", block: CHAT_BLOCK })
    return until(() => tab.of(answer)[length], answer)
  }

  const textsOf = ({ messages }: Record<string, unknown>) =>
    (messages as { parts: [] }[]).map(saidIn)

  test.each(Object.entries(bad))(
    "%s, leaves nothing of the conversation in the room",
    async (_, second) => {
      const name = room()
      api.fill(name, CHAT_BLOCK, [good(1), second])
      const ana = await Tab.open(name, "user:ana")
      expect(await askFor(ana, "shut")).toMatchObject({ code: "unavailable" })
      expect(await kept(name)).toEqual(FAILED)
      expect(await info(name)).toMatchObject({ loaded: false, seq: 0 })
      api.fill(name, CHAT_BLOCK, [good(1), good(2)])
      await wait(1_050)
      expect(textsOf(await askFor(ana, "conversation"))).toEqual(["t1", "t2"])
    },
  )

  test("in a room that already remembered a kick, only the kick is left", async () => {
    const name = room()
    const old = await ticket(name, "user:eve")
    await kick(name, "user:eve")
    api.fill(name, CHAT_BLOCK, [good(1), bad["with invalid base64"]])
    const ana = await Tab.open(name, "user:ana")
    expect(await askFor(ana, "shut")).toMatchObject({ code: "unavailable" })
    expect(await kept(name)).toEqual(FAILED)
    expect(await refusal(name, old)).toMatchObject({ code: Close.kicked })
    api.fill(name, CHAT_BLOCK, [good(1)])
    await wait(1_050)
    expect(textsOf(await askFor(ana, "conversation"))).toEqual(["t1"])
  })
})
