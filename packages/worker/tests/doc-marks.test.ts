import { sumOf } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  block,
  blockId,
  forged,
  letterId,
  lines,
  linesId,
  mark,
  type Piece,
  text,
} from "./doc-forge.ts"
import {
  callEdit,
  DocPeer,
  editCall,
  erasing,
  limits,
  roomText,
  rootsOf,
  snapshotIn,
  within,
} from "./doc-peer.ts"
import { info, mockApi, until, wiki } from "./harness.ts"

beforeEach(() => {
  mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

const send = (name: string, update: Uint8Array) =>
  callEdit(name, editCall(update, { actor: "user:mal", by: undefined }))

const refused = { status: 413, body: { code: "too_big" } }

const times = (count: number, make: (i: number) => Omit<Piece, "after">) =>
  Array.from({ length: count }, (_, i) => make(i))

/** These marks open at the start of a text, and this many spans inside them. */
const opened = (marks: number, runs: number, value = "1") => [
  ...times(marks, (i) => mark(`m${i}`, value)),
  ...times(2 * runs, (i) => (i % 2 ? mark("color", String(i % 4)) : text("a"))),
]

/** One after another, starting from this place. */
const chained = (
  client: number,
  pieces: Omit<Piece, "after">[],
  first: object,
) =>
  forged(
    client,
    0,
    pieces.map(
      (p, i): Piece =>
        i ? { ...p, after: [client, i - 1] } : ({ ...p, ...first } as Piece),
    ),
  )

describe("marks open over many spans", () => {
  test.each([
    ["a thousand marks over a thousand spans", 1_000, 1_000, "1"],
    [
      "one huge mark over a thousand spans",
      1,
      1_000,
      `"${"x".repeat(110_000)}"`,
    ],
  ])("%s: is refused", async (_, marks, runs, value) => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    expect(
      await send(name, chained(77, opened(marks, runs, value), inside)),
    ).toEqual(refused)
    expect(await roomText(name)).toBe("")
  })

  test("a few in each paragraph: the whole page counts, and deleting one frees it", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    const paragraph = (client: number) => {
      const [first, ...rest] = opened(500, 400)
      return forged(client, 0, [
        { ...block("paragraph"), after: blockId(ana.doc) },
        { ...lines, within: [client, 0] },
        { ...(first as Piece), within: [client, 1] },
        ...rest.map((p, i): Piece => ({ ...p, after: [client, i + 2] })),
      ])
    }
    const answers = []
    for (let client = 100; client < 106; client++)
      answers.push((await send(name, paragraph(client))).status)
    expect(answers).toEqual([200, 200, 200, 200, 413, 413])
    expect((await send(name, erasing(100, [[0, 1]]))).status).toBe(200)
    expect((await send(name, paragraph(110))).status).toBe(200)
  })

  test("deleting the end of each mark is refused too", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    const [marks, runs] = [1_000, 1_000]
    const pieces = [
      ...times(marks, (i) => mark(`m${i}`, "1")),
      ...times(marks, (i) => mark(`m${i}`, "null")),
      ...opened(0, runs),
    ]
    const inside = { within: linesId(ana.doc) }
    expect((await send(name, chained(77, pieces, inside))).status).toBe(200)
    expect(await send(name, erasing(77, [[marks, marks]]))).toEqual(refused)
    expect(await roomText(name)).toHaveLength(runs)
  })
})

describe("a mark with a huge list", () => {
  const NUMBERS = 200_000
  const list = JSON.stringify(Array(NUMBERS).fill(0))

  /** Counts how many times someone writes the list from now on. */
  function writings() {
    const written = vi.spyOn(JSON, "stringify")
    const isList = (value: unknown) =>
      Array.isArray(value) && value.length === NUMBERS
    return () => written.mock.calls.filter(([value]) => isList(value)).length
  }

  test("open over two hundred spans: the sum writes the list only once", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    const update = chained(77, opened(1, 200, list), inside)
    expect((await send(name, update)).status).toBe(200)
    const count = writings()
    await within(name, (o) => o.page.sum())
    expect(count()).toBe(1)
  })

  test("does not weigh on each character typed in its text", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    expect(
      (await send(name, chained(77, [mark("m", list)], inside))).status,
    ).toBe(200)
    const count = writings()
    for (let i = 0; i < 20; i++) ana.type("a")
    await ana.saved()
    expect(count()).toBe(0)
  })
})

test("a full page, with three marks open on each piece, passes and gets the sum", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  const inside = { within: linesId(ana.doc) }
  const full = chained(77, opened(3, 74_000), inside)
  expect((await send(name, full)).status).toBe(200)
  await limits(name, { compactMs: 0 })
  const { seq } = await info(name)
  await until(async () => (await snapshotIn(name)).upto === seq, "compacted")
  const { sum } = await until(
    () => ana.json.findLast((f) => f.t === "sum"),
    "the sum",
  )
  expect(sum).toBe(sumOf(rootsOf(ana.doc)))
  ana.push(forged(78, 0, [{ ...text("!"), after: letterId(ana.doc, 73_999) }]))
  await ana.saved()
  expect(ana.refused).toBeUndefined()
})
