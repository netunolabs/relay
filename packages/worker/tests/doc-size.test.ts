import { type BlockState, toBase64 } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { LIMITS } from "../src/doc/limits.ts"
import { BYTES_PER_STEP } from "../src/doc/steps.ts"
import {
  backwards,
  type Erased,
  forged,
  type Id,
  letterId,
  linesId,
  type Piece,
  text,
} from "./doc-forge.ts"
import {
  blockOf,
  bodyOf,
  callEdit,
  cool,
  DocPeer,
  docOf,
  editCall,
  editOn,
  erasing,
  FIELD,
  limits,
  roomText,
  snapshotIn,
  stateOf,
  textOf,
  within,
  Y,
} from "./doc-peer.ts"
import { xmlOf } from "./doc-wild.ts"
import { type FakeApi, info, mockApi, until, wiki } from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

const SLACK = 1.1

const send = async (name: string, update: Uint8Array) => {
  const call = editCall(update, { actor: "user:mal", by: undefined })
  const { status, body } = await callEdit(name, call)
  return body.code ?? status
}

const sizeOf = (name: string) => within(name, (o) => o.page.state().byteLength)

/**
 * A span of another person between each pair of consecutive characters, which it splits into
 * pieces.
 */
const between = (
  client: number,
  [base, from]: Id,
  count: number,
  letters: string,
  erased: Erased[] = [],
) =>
  forged(
    client,
    0,
    Array.from(
      { length: count },
      (_, i): Piece => ({
        ...text(letters),
        after: [base, from + i],
        before: [base, from + i + 1],
      }),
    ),
    erased,
  )

describe("the real size of a page", () => {
  test("does not go over the limit because of someone who writes in the middle of each word", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "a".repeat(4_000))
    await ana.saved()
    await limits(name, { stateBytes: 60_000 })
    const start = letterId(ana.doc, 0)
    const update = between(50, start, 3_000, "x")
    expect(4_000 + update.byteLength).toBeLessThan(60_000)
    expect(await send(name, update)).toBe("full")
    expect(await sizeOf(name)).toBeLessThan(10_000)
    expect(await send(name, between(50, start, 1_000, "x"))).toBe(200)
  })

  /** Deletes every other character, little by little, and says what the room answered. */
  async function riddle(name: string, [client, from]: Id, letters: number) {
    const max = await within(name, (o) => o.limits.openBytes)
    const answers = new Set<unknown>()
    for (let at = 0; at < letters; at += 200) {
      const holes = Array.from({ length: 100 }, (_, i): [number, number] => [
        from + at + i * 2,
        1,
      ])
      answers.add(await send(name, erasing(client, holes)))
      expect(await sizeOf(name)).toBeLessThanOrEqual(max)
    }
    return [...answers]
  }

  test("nor over what the room opens because of someone who deletes every other loose character", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const inside = { within: linesId(ana.doc) }
    expect(await send(name, backwards(50, 10_000, inside))).toBe(200)
    const size = await sizeOf(name)
    await limits(name, { stateBytes: size, openBytes: 1.1 * size })
    expect(await riddle(name, [50, 0], 10_000)).toEqual([200, "full"])
  })

  test("nor when the characters are running text, which the deletions split", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "a".repeat(20_000))
    await ana.saved()
    await limits(name, { stateBytes: 30_000, openBytes: 40_000 })
    const start = letterId(ana.doc, 1)
    expect(await riddle(name, start, 5_000)).toEqual([200, "full"])
  })
})

test("on a page above the limit, deleting character by character does not measure it each time", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  ana.body.insert(0, "a".repeat(300_000))
  await ana.saved()
  await limits(name, { stateBytes: 200_000 })
  let effort = 0
  for (let i = 0; i < 10; i++) {
    ana.body.delete(1_000 * i, 1)
    await ana.saved()
    effort += await within(name, (o) => o.page.effort)
  }
  // Only the first one measures: the count still had the slack of what was written.
  expect(effort).toBeLessThan((1.5 * 300_000) / BYTES_PER_STEP)
  expect(ana.refused).toBeUndefined()
  ana.body.insert(0, "b")
  expect(await ana.refusal()).toMatchObject({ code: "full" })
})

test("a page left at the limit opens again after going cold", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  ana.body.insert(0, "a".repeat(60_000))
  await ana.saved()
  const [base, from] = letterId(ana.doc, 0)
  ana.leave()
  let client = 100
  let spot = from
  // Until nothing more fits: each refusal tries again with half.
  for (let count = 4_000; count >= 1; ) {
    const update = between(client++, [base, spot], count, "x".repeat(100))
    const answer = await send(name, update)
    expect([200, "full"]).toContain(answer)
    if (answer === 200) spot += count
    else count = Math.floor(count / 2)
  }
  expect(await sizeOf(name)).toBeGreaterThan(LIMITS.stateBytes * 0.99)
  // And the slack of someone who also deletes, down to its end.
  let last: unknown = 200
  for (let i = 0; last === 200; i++) {
    const erased: Erased[] = [[base, [[from + i * 2, 1]]]]
    const at: Id = [base, spot + i * 101]
    last = await send(name, between(client++, at, 100, "y".repeat(500), erased))
  }
  expect(last).toBe("full")
  const size = await sizeOf(name)
  expect(size).toBeGreaterThan(LIMITS.stateBytes * 1.05)
  expect(size).toBeLessThanOrEqual(LIMITS.stateBytes * SLACK)
  const before = await roomText(name)
  await until(async () => (await info(name)).pending === 0, "delivered")
  await cool(name)
  const bia = await DocPeer.join(name, "user:bia")
  expect(bia.closed).toBeNull()
  expect(bia.text).toBe(before)
})

describe("replacing the whole content of a large page", () => {
  const PARAGRAPHS = 18_000

  /** Paragraphs with accents and bold, in which the text is only half the size. */
  const write = (say: string, count: number) => (doc: Y.Doc) => {
    const root = doc.getXmlFragment(FIELD)
    root.delete(0, root.length)
    const blocks = Array.from({ length: count }, (_, i) => {
      const block = new Y.XmlElement("paragraph")
      const lines = new Y.XmlText()
      lines.insert(0, `${say} `, { bold: true })
      lines.insert(say.length + 1, `à la carte entrée ${i}, a crème brûlée.`, {
        bold: null,
      })
      block.insert(0, [lines])
      return block
    })
    root.insert(0, blocks)
  }

  /** A page that the API already kept. */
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

  test("through the API passes, accents included, because the result fits, and the page comes back cold", async () => {
    const name = wiki()
    const doc = new Y.Doc()
    doc.transact(() => write("Résumés", PARAGRAPHS)(doc))
    stored(doc)
    const before = await sizeOfStored(name)
    expect(before).toBeGreaterThan(LIMITS.stateBytes * 0.8)
    const update = editOn(doc, write("Émigré", PARAGRAPHS))
    expect(before + update.byteLength / 2).toBeGreaterThan(
      LIMITS.stateBytes * SLACK,
    )
    expect(await send(name, update)).toBe(200)
    expect(await sizeOf(name)).toBeLessThan(LIMITS.stateBytes * SLACK)
    const now = textOf(await docOf(name))
    expect(now.split("\n")).toHaveLength(PARAGRAPHS)
    expect(now).not.toContain("Résumés")
    await until(async () => (await info(name)).pending === 0, "delivered")
    await limits(name, { compactMs: 0 })
    await until(() => api.snapshots.has(name), "snapshot sent")
    api.on.delete("state")
    await cool(name)
    expect(textOf(await docOf(name))).toBe(now)
  })

  const sizeOfStored = async (name: string) => {
    await stateOf(name)
    return sizeOf(name)
  }

  test("with something that does not fit is refused, and nothing changes", async () => {
    const name = wiki()
    const doc = new Y.Doc()
    // The size of a random clientID, from 1 to 5 bytes, would change what fits.
    const [author, editor] = [2 ** 31, 2 ** 31 + 1]
    doc.clientID = author
    doc.transact(() => write("Résumés", 100)(doc))
    stored(doc)
    const before = await sizeOfStored(name)
    await limits(name, { stateBytes: before })
    const text = textOf(await docOf(name))
    const update = editOn(doc, write("Émigré", 150), editor)
    expect(await send(name, update)).toBe("full")
    expect(textOf(await docOf(name))).toBe(text)
    expect(await send(name, editOn(doc, write("Émigré", 95), editor))).toBe(200)
  })
})

describe("a doc at the limit, split into several fields", () => {
  const FIELDS = Array.from({ length: 12 }, (_, i) => `field${i}`)
  // Without what the room keeps, opening or editing a doc like this would freeze it for longer than
  // this.
  const FROZEN_MS = 10_000

  const timed = async (work: () => Promise<unknown>) => {
    const began = Date.now()
    await work()
    expect(Date.now() - began).toBeLessThan(FROZEN_MS)
  }

  /** Ordinary paragraphs, with a bold start. */
  const fill = (field: string, count: number) => (doc: Y.Doc) => {
    const blocks = Array.from({ length: count }, (_, i) => {
      const block = new Y.XmlElement("paragraph")
      const lines = new Y.XmlText()
      const start = `Item ${i}: `
      lines.insert(0, start, { bold: true })
      lines.insert(start.length, "a common line of plain text. ".repeat(4), {
        bold: null,
      })
      block.insert(0, [lines])
      return block
    })
    doc.getXmlFragment(field).push(blocks)
  }

  /** Fills the fields one after another, until nothing more fits in any of them. */
  async function filled(name: string, ana: DocPeer) {
    for (let [i, count] = [0, 800]; count >= 10; i++) {
      const field = FIELDS[i % FIELDS.length] ?? ""
      const answer = await send(name, editOn(ana.doc, fill(field, count)))
      expect([200, "full"]).toContain(answer)
      if (answer === "full") count = Math.floor(count / 4)
    }
    await until(() => ana.page?.blocked === "full", "blocked", 15_000)
  }

  test("opens, edits and closes in the usual time, and the limit is one for all of them", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", { fields: FIELDS })
    await filled(name, ana)
    const size = await sizeOf(name)
    expect(size).toBeGreaterThan(LIMITS.stateBytes * 0.95)
    expect(size).toBeLessThanOrEqual(LIMITS.stateBytes)
    const { text } = await stateOf(name)
    for (const field of FIELDS)
      expect(text[field]?.length).toBeLessThan(LIMITS.stateBytes / 5)

    const more = (field: string) => send(name, editOn(ana.doc, fill(field, 60)))
    expect(await more("field3")).toBe("full")
    expect(await more("new")).toBe("full")

    // Replacing a word still fits, in any of them, and the room does not take long.
    await timed(async () => {
      for (const field of FIELDS)
        ana.doc.transact(() => {
          const line = blockOf(ana.doc, 1, field).get(0) as Y.XmlText
          line.delete(0, 4)
          line.insert(0, "Note")
        })
      await ana.saved()
    })
    expect([ana.refused, ana.closed]).toEqual([undefined, null])

    // What leaves one field makes room in another.
    ana.doc.getXmlFragment("field0").delete(1, 500)
    await ana.saved()
    await until(() => ana.page?.blocked === null, "free")
    expect(await more("field3")).toBe(200)
    expect(await more("new")).toBe(200)

    const { seq } = await info(name)
    await limits(name, { compactMs: 0 })
    await timed(() =>
      until(async () => (await snapshotIn(name)).sent === seq, "sent", 15_000),
    )
    const before = await stateOf(name)
    expect(api.snapshots.get(name)?.text).toEqual(before.text)
    ana.leave()
    await cool(name)
    await timed(async () => {
      const bia = await DocPeer.join(name, "user:bia", { fields: FIELDS })
      expect(xmlOf(bia.doc)).toBe(xmlOf(ana.doc))
      bodyOf(bia.doc, "field7").insert(0, "!")
      await bia.saved()
      expect([bia.refused, bia.closed]).toEqual([undefined, null])
    })
    expect((await stateOf(name)).text).toEqual({
      ...before.text,
      field7: `!\n${before.text.field7}`,
    })
  })
})
