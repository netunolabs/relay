import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { bodyOf, DocPeer, docOf, FIELD, replay, Y } from "./doc-peer.ts"
import { type FakeApi, info, mockApi, until, wiki } from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const bodies = (doc: Y.Doc) =>
  doc
    .getXmlFragment(FIELD)
    .toArray()
    .map((b) => (b as Y.XmlElement).get(0) as Y.XmlText)

const shown = (doc: Y.Doc) => doc.getXmlFragment(FIELD).toString()

/** Someone with undo and redo, one step per change. */
async function writer(name: string, actor: string) {
  const peer = await DocPeer.join(name, actor)
  const { doc } = peer
  const undo = new Y.UndoManager(doc.getXmlFragment(FIELD), {
    captureTimeout: 0,
  })
  const step = (work: () => void) => {
    undo.stopCapturing()
    doc.transact(work)
  }
  return { peer, doc, undo, step }
}

type Writer = Awaited<ReturnType<typeof writer>>

/** The room answered everything, or refused something: waiting longer changes nothing. */
const answered = ({ peer }: Writer) =>
  until(() => peer.refused || peer.isSaved, "answered", 15_000)

const healthy = ({ peer }: Writer) =>
  expect([peer.refused, peer.closed]).toEqual([undefined, null])

async function agree(name: string, writers: Writer[]) {
  await Promise.all(writers.map(answered))
  writers.forEach(healthy)
  const room = shown(await docOf(name))
  await until(() => writers.every(({ doc }) => shown(doc) === room), "equal")
  await until(async () => (await info(name)).pending === 0, "delivered")
  expect(shown(replay(api.log(name)))).toBe(room)
  return room
}

describe("someone who undoes", () => {
  test("brings back the word of a paragraph that also came back", async () => {
    const name = wiki()
    const ana = await writer(name, "user:ana")
    const { doc, undo, step } = ana
    step(() => {
      bodyOf(doc).insert(0, "so ")
      bodyOf(doc).insert(3, "many ", { bold: {} })
      bodyOf(doc).insert(8, "cats", {})
    })
    const whole = shown(doc)
    step(() => bodyOf(doc).delete(3, 5))
    step(() => doc.getXmlFragment(FIELD).delete(0, 1))
    undo.undo()
    step(() => bodyOf(doc).insert(3, "y"))
    undo.undo()
    undo.undo()
    expect(shown(doc)).toBe(whole)
    expect(await agree(name, [ana])).toBe(whole)
  })
})

/** Tommy Ettinger's mulberry32, in JavaScript. */
function seeded(seed: number): (max: number) => number {
  let a = seed
  return (max) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * max)
  }
}

function change({ doc, undo, step }: Writer, pick: (max: number) => number) {
  const what = pick(10)
  if (what < 3) return void undo.undo()
  if (what === 3) return void undo.redo()
  const blocks = bodies(doc)
  const at = pick(blocks.length)
  const body = blocks[at]
  const size = body?.length ?? 0
  step(() => {
    if (!body || what === 4) paragraph(doc, at)
    else if (what === 5) doc.getXmlFragment(FIELD).delete(at, 1)
    else if (what === 6 && size) body.format(pick(size), 1, { bold: {} })
    else if (what === 7 && size) {
      const from = pick(size)
      body.delete(from, 1 + pick(Math.min(size - from, 5)))
    } else body.insert(pick(size + 1), String.fromCharCode(97 + pick(26)))
  })
}

function paragraph(doc: Y.Doc, at: number) {
  const block = new Y.XmlElement("paragraph")
  block.insert(0, [new Y.XmlText("new")])
  doc.getXmlFragment(FIELD).insert(at, [block])
}

test.each([1, 2, 3, 4, 5, 6])(
  "three people who undo and redo at will are never refused (seed %i)",
  async (seed) => {
    const pick = seeded(seed)
    const name = wiki()
    const writers = await Promise.all(
      ["user:ana", "user:bia", "user:caio"].map((actor) => writer(name, actor)),
    )
    for (let i = 0; i < 200; i++) {
      const one = writers[pick(writers.length)]
      if (one) change(one, pick)
      // Sometimes without waiting: each one writes over what they have not seen yet.
      if (!pick(4)) await Promise.all(writers.map(answered))
      writers.forEach(healthy)
    }
    await agree(name, writers)
  },
)
