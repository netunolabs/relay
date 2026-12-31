import { evictDurableObject } from "cloudflare:test"
import { DOC, MAX_FIELDS, sumOf, toBase64 } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { LIMITS } from "../src/doc/limits.ts"
import { block, forged, gone, mark, text, values } from "./doc-forge.ts"
import {
  append,
  bodyOf,
  callEdit,
  DocPeer,
  docOf,
  editCall,
  FIELD,
  limits,
  pageWith,
  rebuilt,
  roomText,
  rootsOf,
  rowsOf,
  snapshotIn,
  stateOf,
  textOf,
  Y,
} from "./doc-peer.ts"
import { xmlOf } from "./doc-wild.ts"
import { type FakeApi, info, mockApi, stubOf, until, wiki } from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

const TITLE = "title"
const BOTH = [FIELD, TITLE]
const MAL = 77

const typeIn = ({ doc }: DocPeer, field: string, letters: string) =>
  bodyOf(doc, field).insert(bodyOf(doc, field).length, letters)

const shows = (peer: DocPeer, field: string, letters: string) =>
  until(() => textOf(peer.doc, field) === letters, `${field}: ${letters}`)

/** Ana's two fields, with something written, and someone else in them. */
async function pair(name: string) {
  const fields = BOTH
  const ana = await DocPeer.join(name, "user:ana", { fields })
  const mal = await DocPeer.join(name, "user:mal", { fields })
  typeIn(ana, FIELD, "body")
  typeIn(ana, TITLE, "name")
  await shows(mal, FIELD, "body")
  await shows(mal, TITLE, "name")
  await ana.saved()
  return [ana, mal] as const
}

/**
 * Everyone sees the same in every field: those present, the API, whoever enters and the room that
 * wakes.
 */
async function agreed(name: string, ...peers: DocPeer[]): Promise<string> {
  const { seq } = await info(name)
  await limits(name, { compactMs: 0 })
  await until(async () => (await snapshotIn(name)).sent === seq, "compacted")
  const room = xmlOf(await docOf(name))
  const sum = sumOf(rootsOf(await docOf(name)))
  for (const peer of peers) {
    await until(() => xmlOf(peer.doc) === room, "the same page")
    expect(sumOf(rootsOf(peer.doc))).toBe(sum)
    expect([peer.refused, peer.closed, peer.restarts]).toEqual([
      undefined,
      null,
      0,
    ])
  }
  const late = await DocPeer.join(name, "user:bia")
  expect(xmlOf(late.doc)).toBe(room)
  late.leave()
  expect(xmlOf(rebuilt(api, name))).toBe(room)
  await evictDurableObject(stubOf(name))
  expect(xmlOf(await docOf(name))).toBe(room)
  return room
}

const refused = (n: number) => ({
  ...{ t: "refused", block: DOC, n, code: "shape" },
})

/** One piece for each field, in the count of a single person. */
const into = (fields: string[], what = block("paragraph"), clock = 0) =>
  forged(
    MAL,
    clock,
    fields.map((field) => ({ ...what, field })),
  )

const some = (count: number, prefix = "f") =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`)

describe("an edit in a field that cannot exist", () => {
  const names = ["", "a b", "a/b", "_a", "café", "__proto__", "a".repeat(65)]
  const others: [string, () => Uint8Array][] = [
    ["a map", () => blind((d) => d.getMap("new").set("a", 1))],
    [
      "a map with a block inside",
      () => blind((d) => d.getMap("new").set("a", new Y.XmlElement("p"))),
    ],
    ["a list of values", () => blind((d) => d.getArray("new").push([1]))],
    ["a text", () => blind((d) => d.getText("new").insert(0, "x"))],
    ["a loose mark", () => into(["new"], mark("bold", "true"))],
    [
      "a map, under the name of a field that everyone uses",
      () => blind((d) => d.getMap(TITLE).set("a", 1)),
    ],
    [
      "a list, under the name of a field that everyone uses",
      () => blind((d) => d.getArray(TITLE).push([1])),
    ],
    [
      "a text, under the name of a field that everyone uses",
      () => blind((d) => d.getText(TITLE).insert(0, "x")),
    ],
    [
      "a good field and a bad one in the same edit",
      () =>
        forged(MAL, 0, [
          { ...block("paragraph"), field: "new" },
          { ...text("x"), field: TITLE },
        ]),
    ],
    [
      "an attribute in place of a field",
      () => forged(MAL, 0, [{ ...values("a"), field: "new", key: "color" }]),
    ],
  ]

  test.each([
    ...names.map((n): [string, () => Uint8Array] => [
      `"${n}"`,
      () => into([n]),
    ]),
    ...names.map((n): [string, () => Uint8Array] => [
      `"${n}", already deleted`,
      () => into([n], gone(1)),
    ]),
    ...others,
  ])("%s: is refused whole, and the others go on", async (_, make) => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    const rows = await rowsOf(name)
    const before = await stateOf(name)
    mal.push(make())
    expect(await mal.refusal()).toEqual(refused(mal.sent))
    expect(await rowsOf(name)).toBe(rows)
    expect(await stateOf(name)).toEqual(before)
    const call = editCall(make(), { actor: "user:mal", by: undefined })
    expect(await callEdit(name, call)).toEqual({
      status: 413,
      body: { code: "shape" },
    })
    typeIn(ana, TITLE, "!")
    typeIn(ana, FIELD, "?")
    await ana.saved()
    await shows(mal, FIELD, "body?")
    expect(mal.closed).toBeNull()
    await agreed(name, ana)
    expect((await stateOf(name)).text).toEqual({
      [FIELD]: "body?",
      [TITLE]: "name!",
    })
  })
})

/** An edit made without seeing the doc. */
function blind(work: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc()
  work(doc)
  return Y.encodeStateAsUpdate(doc)
}

describe("a field that nobody opened", () => {
  test("with something inside gets in, and everyone has it, even without an editor on it", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    append("from afar", "summary")(mal.doc)
    await mal.saved()
    await shows(ana, "summary", "from afar")
    expect(await agreed(name, ana, mal)).toContain("from afar")
    expect((await stateOf(name)).text).toEqual({
      [FIELD]: "body",
      [TITLE]: "name",
      summary: "from afar",
    })
    expect(api.snapshots.get(name)?.text).toEqual((await stateOf(name)).text)
  })

  test("made as a list of blocks gets in too: in the edit, the two are equal", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    mal.push(blind((d) => d.getArray("new").push([new Y.XmlElement("p")])))
    await until(() => ana.doc.getXmlFragment("new").length, "shown")
    expect(await agreed(name, ana)).toContain("new: <p></p>")
  })

  test("that already arrives deleted gets in, and does not show up anywhere", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    const seen = xmlOf(ana.doc)
    mal.push(into(["summary"], gone(1)))
    await mal.saved()
    expect(await agreed(name, ana, mal)).toBe(seen)
    expect(Object.keys((await stateOf(name)).text).sort()).toEqual(BOTH.sort())
  })
})

describe("too many fields", () => {
  test("in a single edit: is refused, and the same one with one less gets in", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    const rows = await rowsOf(name)
    const free = MAX_FIELDS - BOTH.length
    const send = (count: number) => {
      const extra = { actor: "user:mal", by: undefined }
      return callEdit(name, editCall(into(some(count)), extra))
    }
    mal.push(into(some(MAX_FIELDS + 1)))
    expect(await mal.refusal()).toEqual(refused(mal.sent))
    expect(await send(free + 1)).toEqual({
      ...{ status: 413, body: { code: "shape" } },
    })
    expect(await rowsOf(name)).toBe(rows)
    expect((await send(free)).status).toBe(200)
    typeIn(ana, TITLE, "!")
    await ana.saved()
    const room = await agreed(name, ana)
    expect(room.split("\n")).toHaveLength(MAX_FIELDS)
  })

  test("in a doc that already came like that from the API: what exists can still be edited, and no other is created", async () => {
    const name = wiki()
    const doc = pageWith("body")
    for (const field of some(MAX_FIELDS)) append("x", field)(doc)
    const data = toBase64(Y.encodeStateAsUpdate(doc))
    api.on.set("state", () =>
      Response.json({
        last: 0,
        snapshot: { upto: 0, data, editor: 0 },
        entries: [],
        clients: [],
      }),
    )
    const ana = await DocPeer.join(name)
    typeIn(ana, "f7", "y")
    typeIn(ana, FIELD, "!")
    append("one more block", "f7")(ana.doc)
    await ana.saved()
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    expect(await roomText(name, "f7")).toBe("xy\none more block")
    append("one too many", "extra")(ana.doc)
    expect(await ana.refusal()).toEqual(refused(ana.sent))
  })

  // The name stays in the document forever, and Yjs looks through all of them for each field it
  // writes.
  test("that arrive already deleted, by the thousands: they stop, and the doc stays light", async () => {
    const name = wiki()
    const [ana] = await pair(name)
    const extra = { actor: "user:mal", by: undefined }
    const answers = new Set<unknown>()
    const PER_EDIT = MAX_FIELDS - BOTH.length
    for (let i = 0; i < 40; i++) {
      const update = into(some(PER_EDIT, `n${i}-`), gone(1), i * PER_EDIT)
      const { status, body } = await callEdit(name, editCall(update, extra))
      answers.add(body.code ?? status)
    }
    expect([...answers]).toEqual([200, "shape"])
    expect((await docOf(name)).share.size).toBeLessThanOrEqual(LIMITS.names)
    typeIn(ana, TITLE, "!")
    ana.doc.getXmlFragment(FIELD).delete(0, 1)
    append("again")(ana.doc)
    await ana.saved()
    expect(ana.refused).toBeUndefined()
    await agreed(name, ana)
  })
})
