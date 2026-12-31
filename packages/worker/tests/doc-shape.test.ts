import { Close } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { blockId, forged, linesId, mark, values } from "./doc-forge.ts"
import {
  append,
  bodyOf,
  callEdit,
  DocPeer,
  editCall,
  editOn,
  erasing,
  FIELD,
  roomText,
  rowsOf,
  textOf,
  varints,
  Y,
} from "./doc-peer.ts"
import { type FakeApi, info, mockApi, until, wiki } from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const attribute = (value: unknown) => (doc: Y.Doc) => {
  const block = doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
  block.setAttribute("a", value as string)
}

function nested(levels: number): Y.XmlElement {
  const outer = new Y.XmlElement("list")
  if (levels > 1) outer.insert(0, [nested(levels - 1)])
  return outer
}
const nest = (levels: number) => (doc: Y.Doc) =>
  doc.getXmlFragment(FIELD).push([nested(levels)])

/** A value with this many lists, one inside the other. */
const deep = (levels: number): unknown =>
  Array.from({ length: levels }).reduce((inside) => [inside], "[")
const deepMark = (levels: number) => (doc: Y.Doc) =>
  forged(77, 0, [
    { ...mark("color", JSON.stringify(deep(levels))), within: linesId(doc) },
  ])

/** An edit made without seeing the page, which puts something else at its root. */
function blind(work: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc()
  work(doc)
  return Y.encodeStateAsUpdate(doc)
}

/** The first piece of the page's text: whose it is, and where it starts. */
function firstLetter(doc: Y.Doc): { client: number; clock: number } {
  const id = bodyOf(doc)._start?.id
  if (!id) throw new Error("the page has no text")
  return id
}

const refused: [string, (doc: Y.Doc) => Uint8Array][] = [
  ["another document", (doc) => editOn(doc, attribute(new Y.Doc()))],
  ["bytes", (doc) => editOn(doc, attribute(new Uint8Array([1, 2])))],
  ["a map", (doc) => editOn(doc, attribute(new Y.Map()))],
  [
    "an object in the middle of the text",
    (doc) => editOn(doc, (d) => bodyOf(d).insertEmbed(0, { image: 1 })),
  ],
  [
    "loose characters in another field",
    (doc) => editOn(doc, (d) => d.getText("x").insert(0, "x")),
  ],
  [
    "a map in place of a block",
    (doc) =>
      editOn(doc, (d) => d.getXmlFragment(FIELD).push([new Y.Map() as never])),
  ],
  ["a field at the root", () => blind((d) => d.getMap(FIELD).set("a", 1))],
  [
    "loose characters at the root",
    () => blind((d) => d.getText(FIELD).insert(0, "x")),
  ],
  ["loose values at the root", () => blind((d) => d.getArray(FIELD).push([1]))],
  ["blocks that are too deep", (doc) => editOn(doc, nest(101))],
  [
    "lists that are too deep in an attribute",
    (doc) => editOn(doc, attribute(deep(101))),
  ],
  ["lists that are too deep in a mark", deepMark(101)],
  [
    "an attribute with two values, which would not let the block go away",
    (doc) =>
      forged(77, 0, [
        { ...values("a", "b"), within: blockId(doc), key: "color" },
      ]),
  ],
  ["an empty piece", () => varints([1, 1, 77, 0, 0, 0, 0])],
  [
    "the same clientID twice",
    () => varints([3, 1, 77, 0, 0, 1, 1, 78, 0, 0, 1, 1, 77, 1, 0, 1, 0]),
  ],
  [
    "a repeated list of deletions",
    (doc) => {
      const { client, clock } = firstLetter(doc)
      return erasing(client, Array(5_000).fill([clock, 1]))
    },
  ],
  [
    "an empty list of deletions",
    (doc) => erasing(firstLetter(doc).client, [[0, 0]]),
  ],
]

async function pair(name: string) {
  const ana = await DocPeer.join(name)
  const mal = await DocPeer.join(name, "user:mal")
  ana.type("first")
  await mal.shows("first")
  await ana.saved()
  return [ana, mal] as const
}

describe("an edit with something that a page does not keep", () => {
  test.each(refused)(
    "%s: is refused, and the page does not change",
    async (_, make) => {
      const name = wiki()
      const [ana, mal] = await pair(name)
      const rows = await rowsOf(name)
      mal.push(make(mal.doc))
      expect(await mal.refusal()).toEqual({
        t: "refused",
        block: "doc",
        n: mal.sent,
        code: "shape",
      })
      expect(await rowsOf(name)).toBe(rows)
      expect(await roomText(name)).toBe("first")
      ana.type("!")
      await mal.shows("first!")
      expect([ana.closed, mal.closed]).toEqual([null, null])
    },
  )

  test("two parts in a row from the same clientID, which Yjs joins badly, too", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    mal.push(varints([2, 1, 77, 0, 0, 1, 1, 77, 1, 0, 1, 0]), "all")
    expect(await mal.refusal()).toMatchObject({ code: "shape" })
    ana.type("!")
    await mal.shows("first!")
    expect(await roomText(name)).toBe("first!")
  })

  test("through the API, answers 413", async () => {
    const name = wiki()
    const [ana] = await pair(name)
    const call = editCall(editOn(ana.doc, attribute(new Y.Map())))
    expect(await callEdit(name, call)).toEqual({
      status: 413,
      body: { code: "shape" },
    })
  })

  test("and what belongs to a page passes: blocks, attributes and a hundred levels", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    attribute({ level: 2 })(ana.doc)
    attribute("center")(ana.doc)
    ana.body.format(0, 2, { bold: {} })
    nest(100)(ana.doc)
    append("second")(ana.doc)
    attribute(deep(100))(ana.doc)
    ana.body.format(3, 1, { cor: deep(100) as string })
    await ana.saved()
    await until(() => bia.text === ana.text, "equal")
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    expect(await roomText(name)).toBe("first\nsecond")
  })
})

describe("after a refusal", () => {
  test("the room ignores what comes from the same connection, without confirming", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    const saved = mal.savedUpTo
    mal.push(editOn(mal.doc, attribute(new Y.Map())))
    mal.type("I count on it")
    mal.push(mal.state, "all")
    await mal.refusal()
    mal.here({ cursor: 1 })
    await until(() => ana.people.get(mal.me)?.state, "still here")
    expect(mal.savedUpTo).toBe(saved)
    expect(mal.json.filter((f) => f.t === "refused")).toHaveLength(1)
    expect(await roomText(name)).toBe("first")
    mal.leave()
    const back = await DocPeer.join(name, "user:mal")
    back.type("!")
    await ana.shows("first!")
  })
})

describe("a cut message", () => {
  test("closes whoever sent it, and nothing of it stays on the page", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name)
    const rows = await rowsOf(name)
    const whole = editOn(mal.doc, append("half an edit"))
    mal.push(whole.subarray(0, whole.length - 4))
    expect(await mal.out()).toMatchObject({ code: Close.bad_message })
    ana.type("!")
    await ana.saved()
    expect(await roomText(name)).toBe("first!")
    expect(await rowsOf(name)).toBe(rows + 1)
  })

  test("through the API, answers 400", async () => {
    const name = wiki()
    const [ana] = await pair(name)
    const whole = editOn(ana.doc, append("half an edit"))
    const cut = editCall(whole.subarray(0, whole.length - 4))
    expect(await callEdit(name, cut)).toEqual({
      status: 400,
      body: { code: "malformed" },
    })
  })
})

describe("the size", () => {
  test("of an edit has a limit, and only what goes over it is refused", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.body.insert(0, "x".repeat(1_500_000))
    expect(await ana.refusal()).toMatchObject({ code: "too_big" })
    bia.body.insert(0, "y".repeat(1_400_000))
    await bia.saved()
    expect(bia.refused).toBeUndefined()
    expect(await roomText(name)).toHaveLength(1_400_005)
  })

  test("of what was written offline has another, and the person keeps typing", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    for (let i = 0; i < 28; i++) ana.body.insert(0, "x".repeat(100_000))
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    back.type("!")
    await back.saved()
    expect([back.refused, back.closed]).toEqual([undefined, null])
    expect(await roomText(name)).toHaveLength(2_800_001)
    await until(() => api.log(name).length === 4, "delivered")
  })

  test("above both, comes back with `too_big` and the page stays as it was", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    ana.body.insert(0, "x".repeat(3_000_000))
    const back = await DocPeer.open(name, "user:ana", { state: ana.state })
    expect(await back.refusal()).toMatchObject({ code: "too_big" })
    expect(await roomText(name)).toBe("")
    const call = editCall(ana.state)
    expect(await callEdit(name, call)).toEqual({
      status: 413,
      body: { code: "too_big" },
    })
  })
})

describe("the plain text", () => {
  test("comes out without characters that the database refuses, with the emojis whole", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "a\0b\u0007c👩‍🚀\ud800d")
    append("other\tblock")(ana.doc)
    await ana.saved()
    const text = await roomText(name)
    expect(text).toBe("abc👩‍🚀\ufffdd\nother\tblock")
    expect(textOf(ana.doc)).toContain("\0")
  })

  test("of a strange and long page comes out at once", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.doc.transact(() => {
      for (let i = 0; i < 20_000; i++)
        ana.body.insert(0, String(i % 10), i % 2 ? { bold: true } : {})
      nest(90)(ana.doc)
    })
    await ana.saved()
    const began = Date.now()
    expect(await roomText(name)).toHaveLength(20_000)
    expect(Date.now() - began).toBeLessThan(10_000)
  })
})

test("a frame of a type that the page does not know is ignored", async () => {
  const name = wiki()
  const [ana, mal] = await pair(name)
  mal.send(new Uint8Array([9, 0, 0, 0, 0]))
  mal.send(JSON.stringify({ t: "say", id: "1", text: "hi" }))
  mal.type("!")
  await mal.saved()
  await ana.shows("first!")
  expect((await info(name)).connections).toBe(2)
})
