import { evictDurableObject } from "cloudflare:test"
import { fromBase64 } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  backwards,
  block,
  blockId,
  collected,
  type Erased,
  forged,
  gone,
  type Id,
  letterId,
  lines,
  linesId,
  type Piece,
  text,
  values,
} from "./doc-forge.ts"
import {
  append,
  blockOf,
  cool,
  DocPeer,
  delivered,
  docOf,
  erasing,
  FIELD,
  limits,
  rebuilt,
  roomText,
  rowsOf,
  snapshotIn,
  stateOf,
  textOf,
  varints,
  within,
  Y,
} from "./doc-peer.ts"
import { type FakeApi, info, mockApi, stubOf, until, wiki } from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const MAL = 77

/** Ana's page, with one paragraph or more, and someone else on it. */
async function pair(name: string, ...texts: string[]) {
  const ana = await DocPeer.join(name)
  const mal = await DocPeer.join(name, "user:mal")
  const [first = "", ...rest] = texts
  ana.type(first)
  for (const t of rest) append(t)(ana.doc)
  await mal.shows(texts.join("\n"))
  await ana.saved()
  return [ana, mal] as const
}

/**
 * The page of those present, the one the API builds, that of someone who enters now and that of
 * whoever wakes the room.
 */
async function everywhere(name: string): Promise<string[]> {
  await delivered(name)
  const live = await roomText(name)
  const inApi = textOf(rebuilt(api, name))
  const late = await DocPeer.join(name, "user:bia")
  const joined = late.text
  late.leave()
  await evictDurableObject(stubOf(name))
  return [live, inApi, joined, await roomText(name)]
}

/** After a snapshot, the room and those in it see the same page, with these characters. */
async function healed(name: string, letters: string, ...peers: DocPeer[]) {
  const sorted = (all: string) => [...all].sort().join("")
  await delivered(name)
  const { seq } = await info(name)
  await limits(name, { compactMs: 0 })
  await until(async () => (await snapshotIn(name)).sent === seq, "compacted")
  const room = await roomText(name)
  expect(sorted(room)).toBe(sorted(letters))
  for (const peer of peers) {
    await peer.shows(room)
    expect([peer.refused, peer.closed]).toEqual([undefined, null])
  }
  expect(await everywhere(name)).toEqual(Array(4).fill(room))
}

const HUGE = 2 ** 57
const huge: [string, (doc: Y.Doc) => Uint8Array][] = [
  [
    "two pieces whose sum nobody can read back",
    () => varints([1, 2, MAL, 0, 0, HUGE, 0, 2 ** 54, 0]),
  ],
  [
    "a deleted span longer than any page",
    (doc) => forged(MAL, 0, [{ ...gone(2 ** 40 + 1), within: linesId(doc) }]),
  ],
  [
    "a start beyond what can be counted",
    () => forged(MAL, 2 ** 53, [collected(1)]),
  ],
  ["a clientID that Yjs does not pick", () => forged(HUGE, 0, [collected(1)])],
  [
    "a clientID one above the highest",
    () => forged(2 ** 32, 0, [collected(1)]),
  ],
  [
    "an impossible neighbor on the left",
    () => forged(MAL, 0, [{ ...text("x"), after: [MAL, HUGE] }]),
  ],
  [
    "an impossible neighbor on the right",
    () => forged(MAL, 0, [{ ...text("x"), before: [HUGE, 0] }]),
  ],
  [
    "an impossible block",
    () => forged(MAL, 0, [{ ...text("x"), within: [HUGE, HUGE] }]),
  ],
  [
    "the order to delete past the end",
    (doc) => erasing(linesId(doc)[0], [[0, HUGE]]),
  ],
  ["the order to delete from nobody", () => erasing(HUGE, [[0, 1]])],
]

describe("a number that no page would have", () => {
  test.each(huge)("%s: is refused", async (_, make) => {
    const name = wiki()
    const [ana, mal] = await pair(name, "first")
    const rows = await rowsOf(name)
    mal.push(make(mal.doc))
    expect(await mal.refusal()).toMatchObject({ code: "shape" })
    expect(await rowsOf(name)).toBe(rows)
    ana.type("!")
    await ana.saved()
  })

  test("and the page stays readable, reaches the API, sleeps and goes cold", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name, "first")
    for (const [, make] of huge) {
      const again = await DocPeer.join(name, "user:mal")
      again.push(make(mal.doc))
      await again.refusal()
      again.leave()
    }
    ana.type("!")
    await ana.saved()
    expect(await everywhere(name)).toEqual(Array(4).fill("first!"))
    ana.leave()
    mal.leave()
    await cool(name)
    expect((await DocPeer.join(name)).text).toBe("first!")
    expect((await info(name)).stopped).toBeNull()
  })

  test("the highest clientID that Yjs picks passes, and the API receives it", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name, "first")
    const last = 2 ** 32 - 1
    mal.push(forged(last, 0, [{ ...text("?"), after: letterId(mal.doc, 4) }]))
    await ana.shows("first?")
    expect(await everywhere(name)).toEqual(Array(4).fill("first?"))
    expect(api.log(name).at(-1)?.binds).toEqual([last])
  })
})

describe("a piece between two paragraphs", () => {
  const bridge = (doc: Y.Doc) =>
    forged(MAL, 0, [
      { ...text("."), after: letterId(doc, 7), before: letterId(doc, 0, 1) },
    ])

  test("is refused, and what is typed next survives the deletion of the second paragraph", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name, "headline", "article")
    mal.push(bridge(mal.doc))
    expect(await mal.refusal()).toMatchObject({ code: "shape" })
    const mine = `headline${" and what Ana wrote afterwards".repeat(2)}`
    ana.type(mine.slice("headline".length))
    ana.doc.getXmlFragment(FIELD).delete(1, 1)
    await ana.saved()
    expect(await everywhere(name)).toEqual(Array(4).fill(mine))
    expect(ana.text).toBe(mine)
    ana.leave()
    mal.leave()
    await cool(name)
    expect((await DocPeer.join(name)).text).toBe(mine)
  })

  const astray: [string, (doc: Y.Doc) => Piece[]][] = [
    [
      "with its left in the other",
      (doc) => [
        { ...text("."), after: letterId(doc, 7), before: linesId(doc, 1) },
      ],
    ],
    [
      "to the right of an attribute",
      (doc) => [
        { ...values("a"), within: blockId(doc), key: "color" },
        { ...text("."), after: [MAL, 0], before: letterId(doc, 0) },
      ],
    ],
  ]

  test.each(astray)("%s: is refused", async (_, make) => {
    const name = wiki()
    const [ana, mal] = await pair(name, "headline", "article")
    mal.push(forged(MAL, 0, make(mal.doc)))
    expect(await mal.refusal()).toMatchObject({ code: "shape" })
    ana.type("!")
    await ana.saved()
    expect(await everywhere(name)).toEqual(Array(4).fill("headline!\narticle"))
  })
})

// Nobody types like this, but nobody loses anything: the room accepts it, and the snapshot makes
// everyone equal.
describe("a piece that each tab could put in a different place", () => {
  const loose: [string, (doc: Y.Doc) => Piece[], string][] = [
    [
      "that jumps over what the same hand already wrote",
      (doc) => [
        { ...text("a"), after: letterId(doc, 1), before: letterId(doc, 2) },
        { ...text("b"), after: letterId(doc, 1), before: letterId(doc, 2) },
      ],
      "ab",
    ],
    [
      "that jumps over what the same hand already cited",
      (doc) => [
        { ...text("a"), after: letterId(doc, 4), before: letterId(doc, 5) },
        { ...text("b"), after: letterId(doc, 2), before: letterId(doc, 7) },
      ],
      "ab",
    ],
    [
      "that goes in the middle of what it has just typed, without saying its right",
      (doc) => [
        { ...text("abc"), after: letterId(doc, 7) },
        { ...text("d"), after: [MAL, 0] },
      ],
      "abcd",
    ],
  ]

  test.each(loose)("%s: gets in", async (_, make, more) => {
    const name = wiki()
    const [ana, mal] = await pair(name, "headline", "article")
    mal.push(forged(MAL, 0, make(mal.doc)))
    ana.type("!")
    await Promise.all([ana.saved(), mal.saved()])
    await healed(name, `headline!${more}\narticle`, ana, mal)
  })

  test("that the room would read in another order on waking: everyone then sees what it would read", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name, "first")
    const mine = [
      { ...block("paragraph"), after: blockId(mal.doc) },
      { ...lines, within: [9, 0] as const },
      { ...text("ab"), within: [9, 1] as const },
    ]
    mal.push(forged(9, 0, mine))
    mal.push(forged(20, 0, [{ ...text("x"), before: [9, 3] }]))
    mal.push(forged(30, 0, [{ ...text("y"), after: [9, 2] }]))
    await ana.shows("first\nayxb")
    await healed(name, "first\naxby", ana, mal)
    expect(await roomText(name)).toBe("first\naxby")
    expect([ana.restarts, mal.restarts]).toEqual([1, 1])
  })
})

// On an undo in a paragraph that came back, Yjs sends pieces like this, around the copies the same
// tab has just made.
describe("a piece around running text", () => {
  const around: [string, number, number, string][] = [
    ["over one character", 0, 2, "axbc"],
    ["with the same character on both sides", 1, 1, "abxc"],
    ["with its right before its left", 2, 0, "abcx"],
  ]

  test.each(around)(
    "in a paragraph of its own, %s: gets in the same for everyone",
    async (_, after, before, shown) => {
      const name = wiki()
      const [ana, mal] = await pair(name, "first")
      const mine = [
        { ...block("paragraph"), after: blockId(mal.doc) },
        { ...lines, within: [MAL, 0] as const },
        { ...text("abc"), within: [MAL, 1] as const },
      ]
      const x: Piece = {
        ...text("x"),
        after: [MAL, 2 + after],
        before: [MAL, 2 + before],
      }
      mal.push(forged(MAL, 0, mine))
      mal.push(forged(MAL, 5, [x]))
      await ana.shows(`first\n${shown}`)
      expect([mal.refused, mal.closed]).toEqual([undefined, null])
      expect(await everywhere(name)).toEqual(Array(4).fill(`first\n${shown}`))
      await healed(name, `first\n${shown}`, ana)
      expect(ana.restarts).toBe(0)
    },
  )

  test.each(around)(
    "in another person's paragraph, %s: too",
    async (_, after, before, shown) => {
      const name = wiki()
      const [ana, mal] = await pair(name, "first")
      const typed = { ...text("abc"), after: letterId(mal.doc, 4) }
      const x: Piece = {
        ...text("x"),
        after: [MAL, after],
        before: [MAL, before],
      }
      mal.push(forged(MAL, 0, [typed]))
      mal.push(forged(MAL, 3, [x]))
      await ana.shows(`first${shown}`)
      expect(await everywhere(name)).toEqual(Array(4).fill(`first${shown}`))
      await healed(name, `first${shown}`, ana)
      expect(ana.restarts).toBe(0)
    },
  )
})

describe("a piece whose start the page already has", () => {
  const start = (doc: Y.Doc): Piece[] => [
    { ...text("a"), after: letterId(doc, 4) },
  ]
  const lost: [string, (doc: Y.Doc) => Piece][] = [
    [
      "a doubled attribute",
      (doc) => ({ ...values("a", "b"), within: blockId(doc), key: "color" }),
    ],
    [
      "an end that points to another paragraph",
      (doc) => ({ ...text("ab"), before: letterId(doc, 0, 1) }),
    ],
  ]

  test.each(lost)("and its end brings %s: is refused", async (_, make) => {
    const name = wiki()
    const [ana, mal] = await pair(name, "first", "second")
    mal.push(forged(MAL, 0, start(mal.doc)))
    await ana.shows("firsta\nsecond")
    mal.push(forged(MAL, 0, [make(mal.doc)]))
    expect(await mal.refusal()).toMatchObject({ code: "shape" })
    expect(await everywhere(name)).toEqual(Array(4).fill("firsta\nsecond"))
  })

  const elsewhere: [string, (doc: Y.Doc) => Piece][] = [
    ["loose at the root", () => text("ab")],
    [
      "in place of an attribute",
      (doc) => ({ ...text("ab"), within: blockId(doc), key: "color" }),
    ],
    ["loose in a block", (doc) => ({ ...text("ab"), within: blockId(doc) })],
    [
      "in another paragraph",
      (doc) => ({ ...text("ab"), within: linesId(doc, 1) }),
    ],
  ]

  test.each(elsewhere)(
    "and its end claims to be %s: only the end gets in, after the start",
    async (_, make) => {
      const name = wiki()
      const [ana, mal] = await pair(name, "first", "second")
      mal.push(forged(MAL, 0, start(mal.doc)))
      mal.push(forged(MAL, 0, [make(mal.doc)]))
      await ana.shows("firstab\nsecond")
      const root = (await docOf(name)).getXmlFragment(FIELD)
      expect(root.length).toBe(2)
      expect(await everywhere(name)).toEqual(Array(4).fill("firstab\nsecond"))
    },
  )

  test("and its end in the right place gets in", async () => {
    const name = wiki()
    const [ana, mal] = await pair(name, "first")
    const [first] = start(mal.doc)
    mal.push(forged(MAL, 0, start(mal.doc)))
    mal.push(forged(MAL, 0, [{ ...first, ...text("abc") }]))
    await ana.shows("firstabc")
    expect(await everywhere(name)).toEqual(Array(4).fill("firstabc"))
  })
})

test("what the page already has is confirmed, and does not split the text of others", async () => {
  const name = wiki()
  const [ana, mal] = await pair(name, "so 😀 good")
  const x = { ...text("x"), after: letterId(ana.doc, 9) }
  mal.push(forged(MAL, 0, [x]))
  await ana.shows("so 😀 goodx")
  const pieces = () => within(name, (o) => o.page.weight.items)
  const [rows, before] = [await rowsOf(name), await pieces()]
  // The same character, which now claims to be in the middle of the emoji.
  const again: Piece = {
    ...x,
    after: letterId(ana.doc, 3),
    before: letterId(ana.doc, 4),
  }
  mal.push(forged(MAL, 0, [again]))
  await mal.saved()
  expect(mal.refused).toBeUndefined()
  expect(await rowsOf(name)).toBe(rows)
  expect(await pieces()).toBe(before)
  expect(await everywhere(name)).toEqual(Array(4).fill("so 😀 goodx"))
})

// Yjs replaces both halves, even when the piece that separated them does not stay between them.
describe("an emoji split in half", () => {
  const HALF = 4

  /** A page with an emoji, and a deleted paragraph of which only the size is left. */
  async function emoji(name: string) {
    const [ana, mal] = await pair(name, "so 😀 good", "bye")
    const lost = letterId(ana.doc, 0, 1)
    ana.doc.getXmlFragment(FIELD).delete(1, 1)
    await ana.saved()
    await evictDurableObject(stubOf(name))
    return { ana, mal, lost }
  }

  const astray: [string, number, (doc: Y.Doc, lost: Id) => Piece][] = [
    [
      "that also claims to be in a deleted paragraph",
      0,
      (doc, lost) => ({
        ...text("x"),
        after: lost,
        before: letterId(doc, HALF),
      }),
    ],
    [
      "that claims to be in a deleted paragraph, and also deletes the first character",
      1,
      (doc, lost) => ({
        ...text("x"),
        after: lost,
        before: letterId(doc, HALF),
      }),
    ],
    [
      "that claims to be after the end, and stays there",
      0,
      (doc) => ({
        ...text("x"),
        after: letterId(doc, 9),
        before: letterId(doc, HALF),
      }),
    ],
  ]

  test.each(astray)(
    "by a piece %s: is refused, and the emoji stays whole",
    async (_, erased, make) => {
      const name = wiki()
      const { ana, mal, lost } = await emoji(name)
      const [client, clock] = letterId(mal.doc, 0)
      const also: Erased[] = erased ? [[client, [[clock, erased]]]] : []
      mal.push(forged(MAL, 0, [make(mal.doc, lost)], also))
      expect(await mal.refusal()).toMatchObject({ code: "shape" })
      expect(ana.text).toBe("so 😀 good")
      expect(await everywhere(name)).toEqual(Array(4).fill("so 😀 good"))
    },
  )

  test("by a character that goes between the halves: passes, and everyone sees the same", async () => {
    const name = wiki()
    const { ana, mal } = await emoji(name)
    mal.body.insert(HALF, "x")
    await mal.saved()
    await ana.shows(mal.text)
    expect([mal.refused, mal.closed]).toEqual([undefined, null])
    expect(await everywhere(name)).toEqual(
      Array(4).fill("so \ufffdx\ufffd good"),
    )
  })

  test("by someone who deletes one half: passes too", async () => {
    const name = wiki()
    const { ana, mal } = await emoji(name)
    mal.body.delete(HALF, 1)
    await mal.saved()
    await ana.shows(mal.text)
    expect(mal.refused).toBeUndefined()
    expect(await everywhere(name)).toEqual(Array(4).fill("so \ufffd good"))
  })
})

describe("someone who wrote offline, in a paragraph that others deleted", () => {
  /**
   * Bia writes without a network; Ana deletes the paragraph, and the room wakes without its text.
   */
  async function late(work: (doc: Y.Doc) => void) {
    const name = wiki()
    const [ana, bia] = await pair(name, "headline", "article", "footnote")
    bia.held = []
    work(bia.doc)
    ana.doc.getXmlFragment(FIELD).delete(1, 1)
    await ana.saved()
    await evictDurableObject(stubOf(name))
    const kept = Y.decodeUpdate(fromBase64((await stateOf(name)).data))
    expect(kept.structs.some((s) => s instanceof Y.GC)).toBe(true)
    bia.release()
    await bia.saved()
    bia.type("?")
    await ana.shows("headline?\nfootnote")
    expect([bia.refused, bia.closed]).toEqual([undefined, null])
    expect(bia.text).toBe("headline?\nfootnote")
    expect(await everywhere(name)).toEqual(Array(4).fill("headline?\nfootnote"))
  }

  const works: [string, (doc: Y.Doc) => void][] = [
    ["characters in the middle of it", (doc) => bodyOf2(doc).insert(3, "xyz")],
    ["characters at the end of it", (doc) => bodyOf2(doc).insert(7, "xyz")],
    ["bold in it", (doc) => bodyOf2(doc).format(2, 3, { bold: true })],
    [
      "an attribute on it",
      (doc) => blockOf(doc, 1).setAttribute("color", "blue"),
    ],
    [
      "another block inside it",
      (doc) => blockOf(doc, 1).push([new Y.XmlElement("list")]),
    ],
    [
      "its text replaced by another",
      (doc) => {
        bodyOf2(doc).delete(0, 7)
        bodyOf2(doc).insert(0, "new")
      },
    ],
  ]
  const bodyOf2 = (doc: Y.Doc) => blockOf(doc, 1).get(0) as Y.XmlText

  test.each(works)("%s: is not refused, and keeps writing", (_, work) =>
    late(work),
  )

  test("a new paragraph right after it stays on the page", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name, "headline", "article", "footnote")
    bia.held = []
    const fresh = new Y.XmlElement("paragraph")
    fresh.insert(0, [new Y.XmlText("from Bia")])
    bia.doc.getXmlFragment(FIELD).insert(2, [fresh])
    ana.doc.getXmlFragment(FIELD).delete(1, 1)
    await ana.saved()
    await evictDurableObject(stubOf(name))
    bia.release()
    await ana.shows("headline\nfrom Bia\nfootnote")
    expect(bia.refused).toBeUndefined()
    expect(await everywhere(name)).toEqual(
      Array(4).fill("headline\nfrom Bia\nfootnote"),
    )
  })
})

test("two people at the same point, at the same time, both stay", async () => {
  const name = wiki()
  const [ana, mal] = await pair(name, "first")
  const after = letterId(mal.doc, 1)
  const before = letterId(mal.doc, 2)
  mal.push(backwards(90, 50, { after, before }, "x"))
  mal.push(backwards(80, 50, { after, before }, "y"))
  mal.push(
    forged(70, 0, [
      { ...block("paragraph"), after: blockId(mal.doc) },
      { ...lines, within: [70, 0] },
      { ...text("end"), within: [70, 1] },
    ]),
  )
  const all = `fi${"y".repeat(50)}${"x".repeat(50)}rst\nend`
  await ana.shows(all)
  expect(mal.refused).toBeUndefined()
  expect(await everywhere(name)).toEqual(Array(4).fill(all))
})
