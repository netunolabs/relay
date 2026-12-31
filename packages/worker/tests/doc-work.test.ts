import { Close } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Limits } from "../src/doc/limits.ts"
import {
  backwards,
  block,
  blockId,
  forged,
  linesId,
  mark,
  text,
} from "./doc-forge.ts"
import {
  append,
  callEdit,
  DocPeer,
  editCall,
  editOn,
  erasing,
  FIELD,
  limits,
  roomText,
  rowsOf,
  Y,
} from "./doc-peer.ts"
import { mockApi, StoppedMeter, tweak, until, wiki } from "./harness.ts"

beforeEach(() => {
  mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

const send = async (name: string, update: Uint8Array, actor = "user:mal") =>
  (await callEdit(name, editCall(update, { actor, by: undefined }))).status

/** The pace of each person, in bytes per second. A burst is worth eighty seconds. */
const pace = (name: string, bytes: number) =>
  tweak(name, { meter: new StoppedMeter({ messages: 1_000, bytes }) })

const PRODUCTION = 100_000

/** This many characters at the start of the text: each one goes past all those already there. */
const crossing = (client: number, clock: number, count: number, home: object) =>
  forged(
    client,
    clock,
    Array.from({ length: count }, () => ({ ...text("y"), ...home })),
  )

describe("someone who gives the room too much work", () => {
  test("in twenty small messages leaves with 4429, and another person's character gets in soon", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const mal = await DocPeer.join(name, "user:mal", { stubborn: true })
    const inside = { within: linesId(ana.doc) }
    expect(await send(name, backwards(50, 10_000, inside), "user:bia")).toBe(
      200,
    )
    await pace(name, PRODUCTION)
    const rows = await rowsOf(name)
    for (let i = 0; i < 20; i++) mal.push(crossing(60, i * 480, 480, inside))
    ana.type("!")
    await until(() => ana.isSaved, "saved", 40_000)
    expect(await mal.out()).toMatchObject({ code: Close.limited })
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    expect(await rowsOf(name)).toBeLessThanOrEqual(rows + 3)
    // Two of the twenty at most: she did not wait for the work of the others.
    const { length } = (await roomText(name)).match(/y/g) ?? []
    expect(length).toBeLessThanOrEqual(2 * 480)
  })

  test("and is refused midway also spends their own pace, and only theirs", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    expect(await send(name, backwards(50, 20_000, inside), "user:bia")).toBe(
      200,
    )
    await pace(name, PRODUCTION)
    const answers = []
    for (let i = 0; i < 4; i++)
      answers.push(await send(name, crossing(60, 0, 1_000, inside)))
    expect(answers).toEqual([413, 413, 429, 429])
    ana.type("!")
    await ana.saved()
    expect(ana.closed).toBeNull()
  })

  /** How many of these edits pass until the person owes, out of up to thirty. */
  async function many(name: string, make: (i: number) => Uint8Array) {
    // A burst of twenty thousand bytes: without the work, seventy messages would fit.
    await pace(name, 250)
    for (let i = 0; i < 30; i++)
      if ((await send(name, make(i))) === 429) return i
    return Infinity
  }

  const inside = (doc: Y.Doc) => ({ within: linesId(doc) })
  const chores: [
    string,
    Partial<Limits>,
    (doc: Y.Doc) => Uint8Array[],
    (doc: Y.Doc) => (i: number) => Uint8Array,
  ][] = [
    [
      "rebuilding the page that their refusal damaged",
      {},
      (doc) => [
        forged(50, 0, [{ ...text("a".repeat(9_000)), ...inside(doc) }]),
      ],
      (doc) => () => forged(60, 0, [{ ...text("x"), within: blockId(doc) }]),
    ],
    [
      "reopening the page that would become expensive to open",
      {},
      (doc) => [
        forged(50, 0, [{ ...text("z".repeat(9_000)), ...inside(doc) }]),
        backwards(51, 30_000, inside(doc)),
        crossing(60, 0, 1, inside(doc)),
      ],
      () => (i) =>
        erasing(
          50,
          Array.from({ length: 100 }, (_, k) => [1 + i * 200 + k * 2, 1]),
        ),
    ],
    [
      "cleaning the format of a long text",
      {},
      (doc) => [
        forged(50, 0, [
          { ...mark("bold", "1"), ...inside(doc) },
          { ...text("a"), after: [50, 0] },
        ]),
        backwards(51, 2_000, { after: [50, 1] }),
      ],
      () => (i) =>
        forged(60, i, [
          {
            ...mark("color", String(i)),
            after: i ? [60, i - 1] : [50, 0],
            before: [50, 1],
          },
        ]),
    ],
    [
      "joining the two ends of a long text",
      {},
      (doc) => [backwards(50, 40_000, inside(doc))],
      () => (i) =>
        erasing(50, [
          [i * 2, 1],
          [39_999 - i * 2, 1],
        ]),
    ],
    [
      "measuring a page near the limit",
      { stateBytes: 200_000 },
      (doc) => [
        forged(50, 0, [{ ...text("a".repeat(198_000)), ...inside(doc) }]),
        forged(
          51,
          0,
          Array.from({ length: 31 }, () => ({
            ...block("p"),
            after: blockId(doc),
          })),
        ),
      ],
      () => (i) => erasing(51, [[i, 1]]),
    ],
    [
      "counting the pieces of a page near the limit",
      { items: 40_000 },
      (doc) => [backwards(50, 39_990, inside(doc))],
      () => (i) => erasing(50, [[i * 2, 1]]),
    ],
  ]

  test.each(chores)("%s counts too", async (_, change, setup, make) => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    await limits(name, change)
    for (const update of setup(ana.doc))
      expect(await send(name, update, "user:bia")).toBe(200)
    expect(await many(name, make(ana.doc))).toBeLessThan(30)
  })
})

describe("someone who really works is not dropped, at the default pace", () => {
  const rootOf = (doc: Y.Doc) => doc.getXmlFragment(FIELD)
  const paragraph = (i: number) => {
    const one = new Y.XmlElement("paragraph")
    const line = new Y.XmlText()
    const start = `Paragraph number ${i}, `
    line.insert(0, start, { bold: true })
    line.insert(start.length, "with a text the size of an ordinary phrase.", {
      bold: null,
    })
    one.insert(0, [line])
    return one
  }
  const paste = (count: number) => (doc: Y.Doc) =>
    rootOf(doc).push(Array.from({ length: count }, (_, i) => paragraph(i)))
  const linesOf = (doc: Y.Doc) =>
    rootOf(doc)
      .toArray()
      .map((b) => (b as Y.XmlElement).get(0) as Y.XmlText)

  /** The last tab they were in still writes, and the room has everything that is on the screen. */
  async function works(work: (ana: DocPeer, name: string) => Promise<DocPeer>) {
    const name = wiki()
    const first = await DocPeer.join(name)
    await pace(name, PRODUCTION)
    const ana = await work(first, name)
    ana.type("!")
    await ana.saved()
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    expect(await roomText(name)).toBe(
      linesOf(ana.doc)
        .map((l) =>
          (l.toDelta() as { insert: string }[]).map((d) => d.insert).join(""),
        )
        .filter(Boolean)
        .join("\n"),
    )
  }

  test("when they try five times to paste what does not fit", () =>
    works(async (ana, name) => {
      const inside = { within: linesId(ana.doc) }
      const long = (client: number, length: number) =>
        forged(client, 0, [{ ...text("a".repeat(length)), ...inside }])
      for (const client of [50, 51])
        expect(await send(name, long(client, 1_450_000), "user:bia")).toBe(200)
      const more = long(60, 200_000)
      for (let i = 0; i < 5; i++)
        expect(await send(name, more, "user:ana")).toBe(413)
      return ana
    }))

  test("when they paste five thousand paragraphs, make everything bold and undo", () =>
    works(async (ana) => {
      const undo = new Y.UndoManager(rootOf(ana.doc), { captureTimeout: 0 })
      const steps = [
        () => paste(5_000)(ana.doc),
        () => {
          for (const l of linesOf(ana.doc))
            l.format(0, l.length, { bold: true })
        },
      ]
      for (const step of steps) ana.doc.transact(step)
      undo.undo()
      undo.undo()
      undo.redo()
      await ana.saved()
      return ana
    }))

  test("when they import a whole page at once", () =>
    works(async (ana, name) => {
      const update = editOn(ana.doc, paste(10_000))
      expect(await send(name, update, "user:ana")).toBe(200)
      return ana
    }))

  test("when they come back from a day offline, with the page changed by others", () =>
    works(async (ana, name) => {
      const bia = await DocPeer.join(name, "user:bia")
      paste(500)(ana.doc)
      await ana.saved()
      ana.leave()
      for (let i = 0; i < 10_000; i++) {
        const all = linesOf(ana.doc)
        const line = all[(i * 7) % all.length]
        line?.insert((i * 13) % (line.length + 1), "new ")
        if (i % 3 === 0) line?.delete(0, 2)
      }
      for (let i = 0; i < 500; i++) append(`from Bia ${i}`)(bia.doc)
      await bia.saved()
      return DocPeer.join(name, "user:ana", { state: ana.state })
    }))
})
