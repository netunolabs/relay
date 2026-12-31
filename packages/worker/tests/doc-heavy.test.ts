import { evictDurableObject } from "cloudflare:test"
import { toBase64 } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MAX_STEPS } from "../src/doc/steps.ts"
import { Weight } from "../src/doc/weight.ts"
import { Meter } from "../src/room/meter.ts"
import {
  backwards,
  forged,
  type Id,
  letterId,
  linesId,
  mark,
  type Piece,
  text,
} from "./doc-forge.ts"
import {
  blockOf,
  bodyOf,
  callEdit,
  DocPeer,
  docOf,
  editCall,
  editOn,
  erasing,
  FIELD,
  limits,
  roomText,
  rowsOf,
  snapshotIn,
  varints,
  within,
  Y,
} from "./doc-peer.ts"
import { type FakeApi, info, mockApi, stubOf, until, wiki } from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

// An agent would stay in presence for ten seconds, and the room would not sleep.
const send = (name: string, update: Uint8Array) =>
  callEdit(name, editCall(update, { actor: "user:mal", by: undefined }))

const refused = (code: string) => ({ status: 413, body: { code } })

/** How much the page really weighs, without the count, which goes a little over it. */
const itemsOf = (name: string) =>
  within(name, (o) => new Weight(o.page.doc).items)

const MOVED_PER_STEP = 100

/**
 * What it costs the room: the steps it charges for, and the pieces that each gap in a list pushes
 * along. The time would say more about the machine.
 */
async function costOf(work: () => Promise<unknown>): Promise<number> {
  const owed = vi.spyOn(Meter.prototype, "owe")
  const { splice } = Array.prototype
  let moved = 0
  type Splice = Parameters<typeof splice>
  Array.prototype.splice = function (this: unknown[], ...args: Splice) {
    moved += Math.max(0, this.length - args[0])
    return splice.apply(this, args)
  }
  try {
    await work()
  } finally {
    Array.prototype.splice = splice
  }
  const steps = owed.mock.calls.reduce((sum, [, cost]) => sum + cost, 0)
  owed.mockRestore()
  return steps + moved / MOVED_PER_STEP
}

/** An attribute of the first block with this many empty lists inside. */
const lists = (key: string, count: number) => (doc: Y.Doc) =>
  blockOf(doc).setAttribute(key, Array(count).fill([]) as never)

/** Ana still writes, and the page comes back after the room sleeps. */
async function stillWorks(name: string, ana: DocPeer) {
  ana.type("!")
  expect(await costOf(() => ana.saved())).toBeLessThan(MAX_STEPS)
  expect([ana.refused, ana.closed]).toEqual([undefined, null])
  await until(async () => (await info(name)).pending === 0, "delivered")
  await evictDurableObject(stubOf(name))
  expect(await roomText(name)).toMatch(/!$/)
  expect(await within(name, (o) => o.page.effort)).toBeLessThan(MAX_STEPS)
}

describe("the page with too many pieces", () => {
  test("refuses one more, warns before that, and deleting a block frees it", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const lone = new Y.XmlElement("paragraph")
    lone.insert(0, [new Y.XmlText("a")])
    ana.doc.getXmlFragment(FIELD).push([lone])
    await ana.saved()
    await limits(name, { items: 1_000 })
    const inside = { within: linesId(ana.doc, 1) }
    expect((await send(name, backwards(1, 900, inside))).status).toBe(200)
    expect(ana.page?.blocked).toBeNull()
    expect((await send(name, backwards(2, 92, inside))).status).toBe(200)
    await until(() => ana.page?.blocked === "full", "blocked")
    expect(await send(name, backwards(3, 50, inside))).toEqual(refused("full"))
    ana.doc.getXmlFragment(FIELD).delete(1, 1)
    await until(() => ana.page?.blocked === null, "unblocked")
    expect(await itemsOf(name)).toBeLessThan(100)
    ana.type("back again")
    await ana.saved()
    expect(ana.refused).toBeUndefined()
  })

  test("adds up those of all fields: full because of one, refuses in the other, and deleting in one frees both", async () => {
    const name = wiki()
    const fields = [FIELD, "title"]
    const ana = await DocPeer.join(name, "user:ana", { fields })
    await limits(name, { items: 1_000 })
    const body = { within: linesId(ana.doc) }
    const title = { within: linesId(ana.doc, 0, "title") }
    expect((await send(name, backwards(1, 600, body))).status).toBe(200)
    expect(await send(name, backwards(2, 600, title))).toEqual(refused("full"))
    expect((await send(name, backwards(2, 390, title))).status).toBe(200)
    await until(() => ana.page?.blocked === "full", "blocked")
    for (const inside of [body, title])
      expect(await send(name, backwards(3, 50, inside))).toEqual(
        refused("full"),
      )
    ana.body.delete(0, ana.body.length)
    await until(() => ana.page?.blocked === null, "unblocked")
    expect((await send(name, backwards(3, 50, title))).status).toBe(200)
    expect(ana.refused).toBeUndefined()
  })

  test("does not refuse someone who only deletes, up to what fits in memory", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "x".repeat(2_000))
    await ana.saved()
    await limits(name, { items: 100, openItems: 1_000 })
    const [client, clock] = letterId(ana.doc, 0)
    const holes = (count: number) =>
      erasing(
        client,
        Array.from({ length: count }, (_, i) => [clock + 1 + i * 2, 1]),
      )
    expect(await send(name, holes(800))).toEqual(refused("full"))
    expect(await itemsOf(name)).toBeLessThan(10)
    expect((await send(name, holes(700))).status).toBe(200)
    // One live piece and a third for each deleted character.
    const items = await itemsOf(name)
    expect(items).toBeGreaterThan((700 * 4) / 3)
    expect(items).toBeLessThan((700 * 4) / 3 + 10)
    ana.body.delete(0, ana.body.length)
    await ana.saved()
    expect(await itemsOf(name)).toBeLessThan(10)
  })

  test("counts the lists inside a value, and stops counting when the value goes away", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    await limits(name, { items: 1_000 })
    lists("a", 900)(ana.doc)
    await ana.saved()
    expect(await itemsOf(name)).toBeGreaterThan(900)
    const more = editOn(ana.doc, lists("b", 200))
    expect(await send(name, more)).toEqual(refused("full"))
    await evictDurableObject(stubOf(name))
    await limits(name, { items: 1_000 })
    expect(await send(name, more)).toEqual(refused("full"))
    blockOf(ana.doc).removeAttribute("a")
    await ana.saved()
    expect((await send(name, more)).status).toBe(200)
    expect(await itemsOf(name)).toBeLessThan(300)
  })

  test("that is already over the limit only accepts what does not make it grow", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    expect((await send(name, backwards(1, 1_500, inside))).status).toBe(200)
    await limits(name, { items: 1_000 })
    await until(() => ana.body.length === 1_500, "shown")
    ana.body.delete(0, 10)
    ana.doc.transact(() => {
      ana.body.delete(0, 10)
      ana.type("z")
    })
    await ana.saved()
    expect(ana.refused).toBeUndefined()
    ana.body.insert(0, "y")
    expect(await ana.refusal()).toMatchObject({ code: "full" })
  })
})

describe("a message that would take too much work", () => {
  const PIECES = 200_000

  const crowds: [string, (doc: Y.Doc) => Uint8Array][] = [
    [
      "two-byte pieces",
      () =>
        varints([
          ...[1, PIECES, 77, 0],
          ...Array.from({ length: PIECES }, () => [0, 1]).flat(),
          0,
        ]),
    ],
    [
      "deleted spans",
      () =>
        erasing(
          77,
          Array.from({ length: PIECES }, (_, i) => [i * 2, 1]),
        ),
    ],
    ["lists inside an attribute", (doc) => editOn(doc, lists("a", PIECES))],
    [
      "lists inside a mark",
      (doc) =>
        forged(77, 0, [
          {
            ...mark("color", JSON.stringify(Array(PIECES).fill([]))),
            within: linesId(doc),
          },
        ]),
    ],
  ]

  test.each(crowds)(
    "with thousands of %s: is refused on reading",
    async (_, make) => {
      const name = wiki()
      const ana = await DocPeer.join(name)
      const update = make(ana.doc)
      ana.push(update)
      expect(await ana.refusal()).toMatchObject({ code: "too_big" })
      expect(await rowsOf(name)).toBe(2)
      expect(await send(name, update)).toEqual(refused("too_big"))
    },
  )

  test("with characters at a point that already has thousands: is refused", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    expect((await send(name, backwards(50, 40_000, inside))).status).toBe(200)
    expect(await send(name, backwards(60, 4_000, inside))).toEqual(
      refused("too_big"),
    )
    expect(await rowsOf(name)).toBe(3)
    expect((await send(name, backwards(60, 40, inside))).status).toBe(200)
    await stillWorks(name, ana)
  })

  test("that splits into thousands what it brings itself: is refused", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const split = (count: number) =>
      forged(
        50,
        0,
        [{ ...text("a".repeat(200_000)), within: linesId(ana.doc) }],
        [[50, Array.from({ length: count }, (_, i) => [1 + i * 2, 1])]],
      )
    expect(await send(name, split(90_000))).toEqual(refused("too_big"))
    expect((await send(name, split(1_000))).status).toBe(200)
    await stillWorks(name, ana)
  })

  test("that only deletes, but opens too many gaps before a long end: is refused at once", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    const [letters, tail, holes] = [300_000, 100_000, 149_000]
    const all: Piece[] = [
      { ...text("a".repeat(letters)), within: linesId(ana.doc) },
      ...Array.from(
        { length: tail },
        (_, i): Piece => ({
          ...(i % 2 ? text("b") : mark("color", String(i % 3))),
          after: [50, letters + i - 1],
        }),
      ),
    ]
    expect((await send(name, forged(50, 0, all))).status).toBe(200)
    const every = Array.from({ length: holes }, (_, i): [number, number] => [
      i * 2,
      1,
    ])
    const took = costOf(async () =>
      expect(await send(name, erasing(50, every))).toEqual(refused("full")),
    )
    expect(await took).toBeLessThan(MAX_STEPS)
    expect(await roomText(name)).toHaveLength(letters + tail / 2)
  })
})

describe("an edit that takes work and passes without freezing the room", () => {
  test("deleting thousands of loose characters from a formatted text", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const count = 30_000
    const bold: Piece[] = [
      { ...mark("bold", "true"), within: linesId(ana.doc) },
      { ...text("a"), after: [50, 0] },
      ...Array.from({ length: count }, (_, i) => ({
        ...text("a"),
        after: [50, 0] as const,
        before: [50, i + 1] as const,
      })),
    ]
    // A tab does the cleanup that the room leaves alone, and this test measures only the room.
    ana.leave()
    expect((await send(name, forged(50, 0, bold))).status).toBe(200)
    const all = erasing(50, [[1, count]])
    const took = costOf(async () =>
      expect((await send(name, all)).status).toBe(200),
    )
    expect(await took).toBeLessThan(MAX_STEPS)
    expect(await roomText(name)).toBe("a")
  })

  test("thousands of marks open around loose characters", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    const marks = 3_000
    const pieces = Array.from({ length: 20_000 }, (_, i): Piece => {
      const place = i
        ? { after: [40, Math.min(i, marks) - 1] as const }
        : { within: linesId(ana.doc) }
      if (i < marks) return { ...mark(`mark${i}`, "1"), ...place }
      return { ...text("a"), ...place, before: i > marks ? [40, i - 1] : null }
    })
    const took = costOf(async () =>
      expect((await send(name, forged(40, 0, pieces))).status).toBe(200),
    )
    expect(await took).toBeLessThan(MAX_STEPS)
  })

  test("splitting the start of a huge page into thousands, and then emptying it", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.leave()
    const [letters, holes] = [80_000, 40_000]
    const after = Array.from({ length: 60_000 }, (_, i): Piece => {
      const what = i % 2 ? text("b") : mark("color", String(i % 3))
      return { ...what, after: [50, letters + i - 1] }
    })
    const all: Piece[] = [
      { ...text("a".repeat(letters)), within: linesId(ana.doc) },
      ...after,
    ]
    expect((await send(name, forged(50, 0, all))).status).toBe(200)
    const every = Array.from({ length: holes }, (_, i): [number, number] => [
      i * 2,
      1,
    ])
    const took = costOf(async () =>
      expect((await send(name, erasing(50, every))).status).toBe(200),
    )
    expect(await took).toBeLessThan(MAX_STEPS)
    const rest = costOf(async () => {
      const whole = erasing(50, [[0, letters + 60_000]])
      expect((await send(name, whole)).status).toBe(200)
    })
    expect(await rest).toBeLessThan(MAX_STEPS)
    expect(await roomText(name)).toBe("")
    expect(await itemsOf(name)).toBeLessThan(100)
  })
})

test("selecting all and deleting on a page of forty thousand paragraphs does not freeze the room", async () => {
  const name = wiki()
  const doc = new Y.Doc()
  const blocks = Array.from({ length: 40_000 }, () => {
    const block = new Y.XmlElement("paragraph")
    block.insert(0, [new Y.XmlText("a")])
    return block
  })
  doc.getXmlFragment(FIELD).push(blocks)
  api.on.set("state", () =>
    Response.json({
      last: 0,
      snapshot: {
        upto: 0,
        data: toBase64(Y.encodeStateAsUpdate(doc)),
        editor: 0,
      },
      entries: [],
      clients: [],
    }),
  )
  expect(await roomText(name)).toHaveLength(79_999)
  const all = Y.getState(doc.store, doc.clientID)
  const took = costOf(async () => {
    const { status } = await send(name, erasing(doc.clientID, [[0, all]]))
    expect(status).toBe(200)
  })
  expect(await took).toBeLessThan(MAX_STEPS)
  expect(await roomText(name)).toBe("")
})

describe("a page that would take minutes to open", () => {
  // Each message is cheap on arrival. Only a read of everything at once, in clientID order, walks
  // all characters of one for each of the other.
  async function trap(name: string, count: number, sleeps = false) {
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    const first = await send(name, backwards(50, count, inside))
    const between = await send(name, backwards(40, 1, inside, "z"))
    if (sleeps) {
      ana.leave()
      await evictDurableObject(stubOf(name))
    }
    const last = await send(name, backwards(60, count, { before: [40, 0] }))
    return { ana, answers: [first, between, last] }
  }

  test("does not form: the message that would make it so is refused", async () => {
    const name = wiki()
    const { ana, answers } = await trap(name, 8_000)
    expect(answers).toEqual([
      expect.objectContaining({ status: 200 }),
      expect.objectContaining({ status: 200 }),
      refused("full"),
    ])
    await stillWorks(name, ana)
  })

  test("not even if the room slept before it", async () => {
    const { answers } = await trap(wiki(), 8_000, true)
    expect(answers.map((a) => a.status)).toEqual([200, 200, 413])
  })

  test("and the same, on a small scale, gets in", async () => {
    const name = wiki()
    const { ana, answers } = await trap(name, 200)
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200])
    await until(() => ana.body.length === 401, "shown")
    await stillWorks(name, ana)
  })
})

test("many edits that take work become a snapshot ahead of time", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  const inside = { within: linesId(ana.doc) }
  await limits(name, { compactSteps: 100_000 })
  await send(name, backwards(50, 1_000, inside))
  expect(await snapshotIn(name)).toMatchObject({ upto: 0 })
  await send(name, backwards(60, 200, inside))
  const { seq } = await info(name)
  await until(async () => (await snapshotIn(name)).upto === seq, "compacted")
})

test("someone who already wrote thousands of pieces still writes where another person writes", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  const count = 45_000
  const inside = { within: linesId(ana.doc) }
  expect((await send(name, backwards(50, count, inside))).status).toBe(200)
  const before: Id = [50, count - 1]
  const letter = (client: number, clock: number) =>
    send(name, forged(client, clock, [{ ...text("y"), before }]))
  expect(await letter(60, 0)).toMatchObject({ status: 200 })
  expect(await letter(50, count)).toMatchObject({ status: 200 })
  await stillWorks(name, ana)
})

describe("what a person does in one go on a large page", () => {
  const WORDS = 20_000

  async function book(name: string) {
    const ana = await DocPeer.join(name)
    ana.doc.transact(() => {
      for (let i = 0; i < WORDS; i += 1_000)
        ana.body.insert(ana.body.length, "home ".repeat(1_000), {
          bold: i % 2_000 === 0 || null,
        })
    })
    await ana.saved()
    return ana
  }

  const works: [string, (body: Y.XmlText) => void, string][] = [
    [
      "replacing a word in five thousand places",
      (body) => {
        for (let i = WORDS - 4; i >= 0; i -= 4) {
          body.delete(i * 5, 4)
          body.insert(i * 5, "hut")
        }
      },
      "hut home home home ".repeat(WORDS / 4),
    ],
    [
      "making five thousand words bold",
      (body) => {
        for (let i = WORDS - 4; i >= 0; i -= 4)
          body.format(i * 5, 4, { bold: true })
      },
      "home ".repeat(WORDS),
    ],
    [
      "deleting everything and pasting another text",
      (body) => {
        body.delete(0, body.length)
        body.insert(0, "new ".repeat(WORDS))
      },
      "new ".repeat(WORDS),
    ],
  ]

  test.each(works)("%s: passes", async (_, work, result) => {
    const name = wiki()
    const ana = await book(name)
    ana.doc.transact(() => work(ana.body))
    await ana.saved()
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    const kept = bodyOf(await docOf(name)).toDelta() as { insert: string }[]
    expect(kept.map((d) => d.insert).join("")).toBe(result)
  })

  test("pasting a thousand paragraphs: passes", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const update = editOn(ana.doc, (doc) => {
      const blocks = Array.from({ length: 1_000 }, (_, i) => {
        const block = new Y.XmlElement("paragraph")
        const line = new Y.XmlText()
        line.insert(0, `line ${i}`, { bold: true })
        block.insert(0, [line])
        return block
      })
      doc.getXmlFragment(FIELD).insert(1, blocks)
    })
    ana.push(update)
    await ana.saved()
    expect(ana.refused).toBeUndefined()
    const kept = await docOf(name)
    expect(blockOf(kept, 1_000).toString()).toContain("line 999")
  })
})
