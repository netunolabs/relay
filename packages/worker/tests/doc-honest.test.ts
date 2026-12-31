import { evictDurableObject } from "cloudflare:test"
import { type BlockState, toBase64 } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  append,
  callEdit,
  DocPeer,
  docOf,
  editCall,
  editOn,
  FIELD,
  limits,
  rebuilt,
  snapshotIn,
  textOf,
  within,
  Y,
} from "./doc-peer.ts"
import { seeded, xmlOf } from "./doc-wild.ts"
import { type FakeApi, info, mockApi, stubOf, until, wiki } from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

const rootOf = (doc: Y.Doc) => doc.getXmlFragment(FIELD)

const lines = (count: number) => (doc: Y.Doc) =>
  rootOf(doc).push(
    Array.from({ length: count }, (_, i) => {
      const block = new Y.XmlElement("paragraph")
      block.insert(0, [new Y.XmlText(`line ${i}`)])
      return block
    }),
  )

/** A page made before this room existed, which the API returns. */
function stored(doc: Y.Doc) {
  const data = toBase64(Y.encodeStateAsUpdate(doc))
  const state: BlockState = {
    last: 0,
    snapshot: { upto: 0, data, editor: 0 },
    entries: [],
    clients: [],
  }
  api.on.set("state", () => Response.json(state))
}

const accepted = async (peer: DocPeer) => {
  await until(() => peer.refused || peer.isSaved, "answered")
  expect([peer.refused, peer.closed]).toEqual([undefined, null])
}

const compacted = async (name: string) => {
  await limits(name, { compactMs: 0 })
  await until(
    async () => (await snapshotIn(name)).sent === (await info(name)).seq,
    "compacted",
  )
}

test("the level of a title changes three times offline, with undo on", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  const title = new Y.XmlElement("heading")
  title.setAttribute("level", "1")
  title.insert(0, [new Y.XmlText("title")])
  rootOf(ana.doc).push([title])
  await ana.saved()
  // With it, Yjs keeps the deleted values, and joins the neighbors.
  const undo = new Y.UndoManager(rootOf(ana.doc))
  ana.leave()
  for (const level of ["2", "3", "1"]) title.setAttribute("level", level)
  ana.type("an hour of text")
  const vector = Y.encodeStateVector(await docOf(name))
  const back = await DocPeer.join(name)
  back.push(Y.encodeStateAsUpdate(ana.doc, vector), "all")
  await accepted(back)
  await compacted(name)
  expect(xmlOf(await docOf(name))).toBe(xmlOf(ana.doc))
  undo.destroy()
})

test("a person alone undoes around a paragraph that came back", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  const bia = await DocPeer.join(name, "user:bia")
  const root = rootOf(ana.doc)
  const undo = new Y.UndoManager(root, { captureTimeout: 0 })
  const type = (i: number, at: number, letters: string) =>
    ((root.get(i) as Y.XmlElement).get(0) as Y.XmlText).insert(at, letters)
  type(0, 0, "abcd")
  type(0, 4, "efgh")
  undo.undo()
  undo.redo()
  type(0, 7, "ijk")
  rootOf(ana.doc).insert(0, [new Y.XmlElement("paragraph")])
  type(1, 6, "op")
  type(1, 13, "c")
  for (let i = 0; i < 3; i++) undo.undo()
  root.delete(0, 1)
  undo.undo()
  await accepted(ana)
  await compacted(name)
  const room = await docOf(name)
  for (const peer of [ana, bia]) await peer.shows(textOf(room))
  expect(xmlOf(rebuilt(api, name))).toBe(xmlOf(room))
  await evictDurableObject(stubOf(name))
  expect(xmlOf(await docOf(name))).toBe(xmlOf(room))
  expect([...textOf(room)].sort()).toEqual([...textOf(ana.doc)].sort())
})

const imports: [string, number, number][] = [
  ["one large and another smaller", 5_000, 1_100],
  ["one small and another larger", 1_100, 5_000],
  ["two equal ones", 2_300, 2_300],
]

test.each(imports)(
  "two imports in the same place, neither having seen the other, pass: %s",
  async (_, first, second) => {
    for (const [one, other] of [
      [2_000, 1_000],
      [1_000, 2_000],
    ] as const) {
      const name = wiki()
      const ana = await DocPeer.join(name)
      ana.leave()
      const send = (update: Uint8Array, actor: string) =>
        callEdit(name, editCall(update, { actor, by: undefined }))
      const mine = editOn(ana.doc, lines(first), one)
      const hers = editOn(ana.doc, lines(second), other)
      expect(await send(mine, "user:ana")).toMatchObject({ status: 200 })
      expect(await send(hers, "user:bia")).toMatchObject({ status: 200 })
      expect(rootOf(await docOf(name)).length).toBe(1 + first + second)
    }
  },
)

/** A page that many people have already edited, in the middle of every sentence. */
function lived(sessions: number, blocks: number): Y.Doc {
  const next = seeded(5)
  const below = (n: number) => Math.floor(next() * n)
  const doc = new Y.Doc()
  const phrase = "an ordinary phrase from a page that someone wrote "
  doc.transact(() => {
    for (let i = 0; i < blocks; i++) append(phrase.repeat(4))(doc)
  })
  for (let s = 0; s < sessions; s++) {
    doc.clientID = 1_000 + s * 7_919
    for (let i = 0; i < 700; i++) {
      const block = rootOf(doc).get(below(blocks)) as Y.XmlElement
      const text = block.get(0) as Y.XmlText
      const at = below(text.length - 8)
      if (next() < 0.55) text.insert(at, "more")
      else text.delete(at, 1 + below(7))
    }
  }
  return doc
}

describe("deleting everything", () => {
  test("passes on an old page with many edits", async () => {
    const name = wiki()
    stored(lived(60, 1_000))
    const ana = await DocPeer.join(name)
    const root = rootOf(ana.doc)
    root.delete(0, root.length)
    await accepted(ana)
    expect(textOf(await docOf(name))).toBe("")
    ana.push(editOn(ana.doc, append("again")))
    await accepted(ana)
  })

  test("also passes on one that started over the limit, and the page accepts edits again", async () => {
    const name = wiki()
    const doc = new Y.Doc()
    doc.transact(() => {
      for (let i = 0; i < 3_800; i++) append("writing ".repeat(125))(doc)
    })
    stored(doc)
    const ana = await DocPeer.join(name)
    const size = await within(name, (o) => o.page.state().byteLength)
    expect(size).toBeGreaterThan(3_900_000)
    await until(() => ana.page?.blocked === "full", "blocked")
    ana.body.delete(496, 8)
    await accepted(ana)
    ana.doc.transact(() => {
      ana.body.delete(0, 400)
      ana.type("x")
    })
    await accepted(ana)
    const root = rootOf(ana.doc)
    root.delete(1, root.length - 1)
    await accepted(ana)
    await until(() => ana.page?.blocked === null, "free")
    ana.type("again")
    await accepted(ana)
  })
})

test("someone who comes back sends the whole page again with one more character", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  for (let i = 0; i < 2; i++) {
    append("a".repeat(800_000))(ana.doc)
    await ana.saved()
  }
  ana.held = []
  ana.type("x")
  ana.held = null
  ana.push(ana.state, "all")
  await accepted(ana)
  expect(textOf(await docOf(name))).toBe(ana.text)
})
