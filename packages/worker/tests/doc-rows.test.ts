import { runInDurableObject } from "cloudflare:test"
import { fromBase64, type LogEntry } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MAX_UNSAVED } from "../src/doc/unsaved.ts"
import {
  append,
  authors,
  blockOf,
  callEdit,
  DocPeer,
  delivered,
  docOf,
  editCall,
  editOn,
  FIELD,
  opensInOrder,
  pace,
  pair,
  replay,
  roomText,
  rowsOf,
  textOf,
  within,
  Y,
} from "./doc-peer.ts"
import {
  expire,
  type FakeApi,
  inside,
  limit,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** Everything the room has, already in the API. */
async function logOf(name: string): Promise<LogEntry[]> {
  await expire(name)
  return api.log(name)
}

const who = ({ actor, by }: LogEntry) => (by ? `${actor} ${by}` : actor)
const lineOf = ({ doc }: DocPeer, i: number) =>
  blockOf(doc, i).get(0) as Y.XmlText

describe("an entry", () => {
  test("joins what a person typed in an interval, with the time of the first character", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const rows = await rowsOf(name)
    const before = Date.now()
    ana.type("c")
    await bia.shows("abc")
    const after = Date.now()
    await wait(20)
    ana.type("de")
    await bia.shows("abcde")
    expect(await rowsOf(name)).toBe(rows)
    ana.save()
    await ana.saved()
    expect(await rowsOf(name)).toBe(rows + 1)
    const row = (await logOf(name)).at(-1) as LogEntry
    expect(row).toMatchObject({ seq: rows + 1, actor: "user:ana", binds: null })
    expect(row.at).toBeGreaterThanOrEqual(before)
    expect(row.at).toBeLessThanOrEqual(after)
    expect(authors([row])).toEqual({ "user:ana": "cde" })
  })

  test("has a single author: each person in their own paragraph makes one per interval", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    append("x")(ana.doc)
    await bia.shows("ab\nx")
    ana.save()
    await ana.saved()
    const rows = await rowsOf(name)
    for (let i = 0; i < 5; i++) {
      bia.type("b")
      lineOf(bia, 1).insert(0, "y")
    }
    await ana.shows("abbbbbb\nyyyyyx")
    expect(await rowsOf(name)).toBe(rows)
    bia.save()
    await bia.saved()
    expect(await rowsOf(name)).toBe(rows + 1)
  })

  test("from the same agent, one per person who asked", async () => {
    const name = wiki()
    const agent = "agent:writer"
    const one = await DocPeer.join(name, agent, { claims: { by: "user:ana" } })
    one.type("a")
    await one.saved()
    await delivered(name)
    const two = await DocPeer.join(name, agent, {
      ...{ claims: { by: "user:bia" }, state: one.state },
      ...{ mine: one.mine, theirs: one.theirs },
    })
    two.doc.clientID = one.doc.clientID
    await pace(name, 120_000)
    const { length } = await logOf(name)
    one.type("b")
    await two.shows("ab")
    two.type("c")
    await one.shows("abc")
    one.type("d")
    await two.shows("abcd")
    const log = (await logOf(name)).slice(length)
    expect(log.map(who)).toEqual([
      ...[`${agent} user:ana`, `${agent} user:bia`, `${agent} user:ana`],
    ])
    expect(opensInOrder(api.log(name))).toBe(true)
  })

  test("does not go over 64 KB, and whoever pastes more than that saves at once", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const rows = await rowsOf(name)
    for (const letter of ["x", "y", "z"]) {
      ana.body.insert(0, letter.repeat(30_000))
      await until(() => bia.text.startsWith(letter), letter)
      const { bytes } = await within(name, (o) => o.unsaved)
      expect(bytes).toBeLessThanOrEqual(MAX_UNSAVED)
    }
    expect(await rowsOf(name)).toBe(rows + 1)
    ana.body.insert(0, "w".repeat(MAX_UNSAVED + 1))
    await ana.saved()
    const log = (await logOf(name)).slice(rows)
    expect(log).toHaveLength(3)
    const sizes = log.map(({ data }) => fromBase64(data).byteLength)
    expect(Math.max(...sizes.slice(0, 2))).toBeLessThanOrEqual(MAX_UNSAVED)
  })

  test("is not created by what the room already has, saved or not", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const rows = await rowsOf(name)
    ana.type("cd")
    await bia.shows("abcd")
    ana.push(ana.state, "all")
    ana.save()
    await ana.saved()
    ana.push(ana.state, "all")
    await ana.saved()
    expect(await rowsOf(name)).toBe(rows + 1)
  })
})

describe("no entry relies on a later one", () => {
  const cases: [string, (peer: DocPeer) => void, string][] = [
    ["to the right of a character", (p) => p.body.insert(3, "!"), "abc!d"],
    ["to the left of a character", (p) => p.body.insert(2, "!"), "ab!cd"],
    ["that deletes a character", (p) => p.body.delete(2, 1), "abd"],
    [
      "that deletes a block",
      (p) => p.doc.getXmlFragment(FIELD).delete(0, 1),
      "",
    ],
  ]
  test.each(cases)(
    "an edit %s another has just written saves the other's entries first, and the other hears first",
    async (_, change, text) => {
      const name = wiki()
      const [ana, bia] = await pair(name)
      const { length } = await logOf(name)
      ana.type("cd")
      await bia.shows("abcd")
      ana.heard.length = 0
      change(bia)
      await ana.shows(text)
      expect(ana.heard).toEqual(["saved", "edit"])
      expect(ana.isSaved).toBe(true)
      expect(await rowsOf(name)).toBe(length + 1)
      const log = await logOf(name)
      const last = log.slice(length)
      expect(last.map(who)).toEqual(["user:ana", "user:bia"])
      expect(opensInOrder(log)).toBe(true)
      expect(textOf(replay(log))).toBe(text)
    },
  )

  test("nor does an edit inside a block that another has just created", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const { length } = await logOf(name)
    append("new")(ana.doc)
    await bia.shows("ab\nnew")
    const block = blockOf(bia.doc, 1)
    block.insert(1, [new Y.XmlText("!")])
    await ana.shows("ab\nnew!")
    const log = await logOf(name)
    // A block with a new text is three edits of hers, and one entry.
    expect(log.slice(length).map(who)).toEqual(["user:ana", "user:bia"])
    expect(opensInOrder(log)).toBe(true)
  })

  test("the owner of a new clientID is saved before anyone sees the first character", async () => {
    const name = wiki()
    const [, bia] = await pair(name)
    const caio = await DocPeer.join(name, "user:caio")
    const { clientID } = caio.doc
    const seen: string[][] = []
    await runInDurableObject(stubOf(name), (o: DurableObject, state) => {
      const { doc } = o as unknown as {
        doc: { broadcast(...args: unknown[]): void }
      }
      const { broadcast } = doc
      doc.broadcast = (...args) => {
        const found = state.storage.sql.exec<{ actor: string }>(
          "SELECT actor FROM clients WHERE client = ?",
          clientID,
        )
        seen.push(found.toArray().map((r) => r.actor))
        broadcast.apply(doc, args)
      }
    })
    caio.type("c")
    await bia.shows("abc")
    expect(seen).toEqual([["user:caio"]])
    expect((await logOf(name)).at(-1)).toMatchObject({ binds: [clientID] })
  })
})

describe("an edit through the API in the middle of typing", () => {
  test("comes after what was already seen, also for whoever built it before that, and the op is not repeated", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const old = await docOf(name)
    const rows = await rowsOf(name)
    ana.type("c")
    await bia.shows("abc")
    const call = editCall(editOn(old, append("from the agent")))
    const seq = rows + 2
    expect(await callEdit(name, call)).toEqual({ status: 200, body: { seq } })
    await ana.saved()
    await bia.shows("abc\nfrom the agent")
    ana.type("d")
    await bia.shows("abcd\nfrom the agent")
    expect(await callEdit(name, call)).toEqual({
      status: 200,
      body: { seq, repeated: true },
    })
    const log = await logOf(name)
    expect(log.slice(rows).map(who)).toEqual([
      ...["user:ana", "agent:writer user:ana", "user:ana"],
    ])
    expect(log.map((e) => e.seq)).toEqual(log.map((_, i) => i + 1))
    expect(opensInOrder(log)).toBe(true)
    expect(textOf(replay(log))).toBe(await roomText(name))
  })
})

test("the day counts what is not saved yet, and what fitted is saved before the no", async () => {
  const name = wiki()
  const [ana, bia] = await pair(name)
  const spent = await within(name, (o) => o.log.spentToday())
  await limit(name, { maxDayBytes: spent + 500 })
  ana.heard.length = 0
  for (let i = 0; i < 100 && !ana.refused; i++) {
    ana.type("c")
    await wait(1)
  }
  expect(await ana.refusal()).toMatchObject({ code: "day" })
  expect(ana.heard.filter((t) => t !== "doc").slice(0, 2)).toEqual([
    ...["saved", "refused"],
  ])
  const { n } = ana.refused as { n: number }
  expect(ana.savedUpTo).toBe(n - 1)
  await bia.shows(await roomText(name))
  expect(await within(name, (o) => o.log.spentToday())).toBeLessThanOrEqual(
    spent + 500,
  )
})

/** Counts the rows that SQLite writes from here on, as Cloudflare charges for them. */
const countWrites = (name: string): Promise<() => number> =>
  inside(name, (sql) => {
    const proto = Object.getPrototypeOf(sql) as SqlStorage
    const real = proto.exec
    let count = 0
    vi.spyOn(proto, "exec").mockImplementation(function (
      this: SqlStorage,
      ...args
    ) {
      const cursor = real.apply(this, args)
      if (!/^\s*select/i.test(args[0])) count += cursor.rowsWritten
      return cursor
    } as SqlStorage["exec"])
    return () => count
  })

/** Each person in their own paragraph, with the clientID already saved. */
async function crowd(name: string, people: number): Promise<DocPeer[]> {
  const peers: DocPeer[] = []
  for (let i = 0; i < people; i++)
    peers.push(await DocPeer.join(name, `user:p${i}`))
  const [first] = peers
  for (let i = 1; i < people; i++) if (first) append("")(first.doc)
  for (const [i, peer] of peers.entries()) {
    await until(() => blockOf(peer.doc, people - 1), "every line")
    lineOf(peer, i).insert(0, ".")
    await peer.saved()
  }
  return peers
}

test.each([1, 2, 5])(
  "typing without a pause costs one row per person and one note per interval: %i",
  async (people) => {
    const [ms, turns, letters] = [200, 10, 20]
    const name = wiki()
    const peers = await crowd(name, people)
    await delivered(name)
    await pace(name, ms)
    const rows = await rowsOf(name)
    const written = await countWrites(name)
    const began = Date.now()
    for (let i = 0; i < turns * letters; i++) {
      for (const [at, peer] of peers.entries()) lineOf(peer, at).insert(1, "a")
      await wait(ms / letters)
    }
    await Promise.all(peers.map((p) => p.saved()))
    await delivered(name)
    // On a slow machine more intervals go by: the comparison is per interval.
    const most = Math.ceil((Date.now() - began) / ms) + 1
    const mine = (await rowsOf(name)) - rows
    expect(mine).toBeGreaterThan(0)
    expect(mine).toBeLessThanOrEqual(people * most)
    expect(written()).toBeLessThanOrEqual((people + 1) * most)
    expect(textOf(replay(api.log(name)))).toBe(peers[0]?.text)
  },
)
