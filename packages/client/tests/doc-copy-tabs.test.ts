import { DOC } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test } from "vitest"
import type * as Y from "yjs"
import { LocalCopy } from "../src/doc/copy.ts"
import { NOTHING_SAVED } from "../src/doc/disk.ts"
import { Fields } from "../src/doc/fields.ts"
import { unmergedOf } from "../src/doc/unmerged.ts"
import type { Excerpt } from "../src/doc/unsent.ts"
import { Vault } from "../src/vault.ts"
import { textOf } from "./doc-room.ts"
import {
  adding,
  block,
  bodyOf,
  pass,
  setUp,
  tearDown,
  typing,
  until,
} from "./doc-tab.ts"

let vault: Vault
beforeEach(() => {
  setUp()
  vault = new Vault("user:ana")
})
afterEach(tearDown)

const NAME = new Vault("user:ana").name("wiki:acme:1", DOC)
const FACTS = { level: "write", editor: 1 } as const

/** Waits for the fake database, which only moves when time passes. */
async function ran<T>(work: Promise<T>): Promise<T> {
  let done = false
  const mark = () => {
    done = true
  }
  work.then(mark, mark)
  await until(() => done, "the database answers")
  return work
}

/** Only a tab's document and its copy. */
async function open(gen?: number) {
  const doc: Y.Doc = new Fields()
  const copy = await ran(LocalCopy.open(vault, NAME, doc, 1, "whole"))
  let locked = false
  copy.follow({ canWrite: () => !locked, pending: true })
  if (gen !== undefined) copy.learn(gen, FACTS)
  await pass(50)
  const write = (text: string) =>
    doc.transact(() => adding(() => block("paragraph", text))(doc))
  const lock = () => {
    locked = true
    doc.on("update", (update: Uint8Array) => copy.ledger.strays.add(update))
  }
  return { doc, copy, write, lock }
}

async function saved(): Promise<string> {
  const { doc, copy } = await open()
  await ran(copy.close())
  return textOf(doc)
}

async function readBy({ copy }: Awaited<ReturnType<typeof open>>) {
  copy.freeze()
  const found = await ran(copy.read())
  if (!found) throw new Error("no copy")
  return found
}

/** A tab reads the copy and empties it. */
async function emptiedBy(tab: Awaited<ReturnType<typeof open>>) {
  expect(await ran(tab.copy.clear(await readBy(tab)))).toBe(true)
}

test("what another tab saves between the read and the end is not deleted", async () => {
  const one = await open(7)
  const two = await open(7)
  one.write("from the first")
  await pass(50)
  const found = await readBy(one)
  expect(found.rows).toHaveLength(1)
  two.write("from the second")
  await pass(50)
  expect(await ran(one.copy.clear(found))).toBe(false)
  one.copy.release()
  const lines = (await saved()).split("\n")
  expect(lines.sort()).toEqual(["from the first", "from the second"])
})

test("unmerged text that another tab keeps between the read and the end stays too", async () => {
  const one = await open(7)
  const two = await open(7)
  const found = await readBy(one)
  const excerpt: Excerpt = {
    ...{ field: null, text: "WORDS", blocks: [], spans: [[1, 0, 5]] },
  }
  const piece = unmergedOf(excerpt, "overwritten")
  two.copy.shelter([piece])
  await pass(50)
  expect(two.copy.shelters([piece])).toBe(true)
  expect(await ran(one.copy.clear(found))).toBe(false)
  expect((await ran(one.copy.read()))?.unmerged).toEqual([piece])
  one.copy.release()
})

/** What happens to the copy after a tab empties it. */
const afterwards = [
  ["was just emptied", async () => {}],
  ["another tab already started over", async () => void (await open(7))],
] as const

test.each(afterwards)(
  "writing in a copy that %s keeps everything again",
  async (_, happens) => {
    const one = await open(7)
    const two = await open(7)
    two.write("before")
    await pass(50)
    await emptiedBy(one)
    await happens()
    two.write("after")
    await pass(100)
    expect(two.copy.works).toBe(true)
    one.copy.release()
    expect(await saved()).toBe("before\nafter")
  },
)

test.each(afterwards)(
  "confirming in a copy that %s keeps everything again too",
  async (_, happens) => {
    const one = await open(7)
    const two = await open(7)
    two.write("before")
    await pass(50)
    await emptiedBy(one)
    await happens()
    two.copy.confirm()
    await pass(500)
    one.copy.release()
    expect(await saved()).toBe("before")
  },
)

test("the new copy does not take what the editor did while locked", async () => {
  const one = await open(7)
  const two = await open(7)
  two.write("from the page")
  two.copy.ledger.confirmed.set(two.doc.clientID, 100)
  await pass(50)
  two.lock()
  two.write("NOT")
  await emptiedBy(one)
  one.copy.release()
  two.copy.confirm()
  await pass(500)
  expect(two.copy.works).toBe(true)
  expect(await saved()).not.toContain("NOT")
})

test("with text still to send, a copy that cannot be rebuilt warns", async () => {
  const one = await open(7)
  const two = await open(7)
  two.write("to send")
  await pass(50)
  two.lock()
  two.write("NOT")
  await emptiedBy(one)
  two.copy.confirm()
  await pass(500)
  expect(two.copy.works).toBe(false)
  one.copy.release()
})

test("when it merges, the copy keeps the other tab's text that this one deleted unseen", async () => {
  const one = await open(7)
  one.write("shared ")
  await pass(50)
  const two = await open(7)
  two.doc.transact(() => typing("to send")(two.doc))
  await ran(two.copy.close())
  one.doc.transact(() => bodyOf(one.doc).delete(0, 1))
  await ran(one.copy.close())
  const three = await open()
  expect(three.copy.salvaged.overwritten.text).toBe("to send")
  for (let i = 0; i < 600; i++) {
    three.write(".")
    if (i % 5 === 4) await pass(5)
  }
  await ran(three.copy.close())
  const four = await open()
  expect(four.copy.salvaged.overwritten.text).toBe("to send")
})

test("two documents with the same name do not mix on disk", async () => {
  const one = await open()
  const two = await open(8)
  two.write("from the new")
  await pass(50)
  one.copy.learn(7, FACTS)
  one.write("from the old")
  await pass(100)
  expect(one.copy.works).toBe(false)
  expect(two.copy.works).toBe(true)
  expect(await saved()).toBe("from the new")
})

test("leaving the old document does not delete the copy of the new one", async () => {
  const one = await open(7)
  one.write("from the old")
  await pass(50)
  // Another tab already changed what is on disk, and this one does not know.
  const two = await open()
  two.copy.freeze()
  const db = indexedDB.open(NAME)
  await until(() => db.readyState === "done", "open")
  const change = db.result.transaction(["rows", "facts"], "readwrite")
  change.objectStore("facts").put(8, "gen")
  await pass(50)
  db.result.close()
  two.copy.release()

  const found = await readBy(one)
  expect(found).toEqual(NOTHING_SAVED)
  expect(await ran(one.copy.clear(found))).toBe(true)
  one.copy.release()
  expect(await saved()).toBe("from the old")
})

test("a database the browser closes midway does not stop the doc", async () => {
  const one = await open(7)
  const { db } = one.copy as unknown as { db: IDBDatabase }
  db.close()
  let heard = 0
  one.doc.on("update", () => heard++)
  expect(() => one.write("more")).not.toThrow()
  expect(heard).toBe(1)
  await pass(50)
  expect(one.copy.works).toBe(false)
})
