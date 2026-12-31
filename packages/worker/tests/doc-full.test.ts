import { evictDurableObject } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { backwards, linesId } from "./doc-forge.ts"
import {
  agentWrites,
  append,
  blockOf,
  bodyOf,
  callEdit,
  DocPeer,
  editCall,
  editOn,
  erasing,
  FIELD,
  hear,
  limits,
  roomText,
  rowsOf,
  within,
  Y,
} from "./doc-peer.ts"
import {
  abort,
  CHAT,
  CHAT_BLOCK,
  type FakeApi,
  info,
  infoOf,
  inside,
  limit,
  mockApi,
  stubOf,
  until,
  wiki,
} from "./harness.ts"
import { RawTab } from "./raw-tab.ts"

let api: FakeApi
let errors: ReturnType<typeof hear>
beforeEach(() => {
  api = mockApi()
  errors = hear("error")
})
afterEach(() => {
  vi.restoreAllMocks()
})

const sizeOf = (name: string) => within(name, (o) => o.page.state().byteLength)

const blockedOf = (peer: DocPeer) => peer.pages.map((p) => p.blocked)

/** A page with twenty thousand characters, and its limit at this many times that. */
async function filled(name: string, stateBytes: number) {
  const ana = await DocPeer.join(name)
  ana.body.insert(0, "x".repeat(20_000))
  await ana.saved()
  await limits(name, { stateBytes })
  return ana
}

/** Every other character deleted, from the start of the text. */
function holes(doc: Y.Doc, count: number): Uint8Array {
  const id = bodyOf(doc)._start?.id
  if (!id) throw new Error("the page has no text")
  const ranges = Array.from({ length: count }, (_, i): [number, number] => [
    id.clock + 1 + i * 2,
    1,
  ])
  return erasing(id.client, ranges)
}

describe("the full page", () => {
  test("refuses new text, without closing anyone, and allows deleting", async () => {
    const name = wiki()
    const ana = await filled(name, 20_100)
    const bia = await DocPeer.join(name, "user:bia")
    bia.type("y".repeat(200))
    expect(await bia.refusal()).toMatchObject({ code: "full" })
    ana.body.delete(500, 1)
    ana.body.delete(0, 19_000)
    ana.type("z".repeat(300))
    await ana.saved()
    expect([ana.refused, ana.closed, bia.closed]).toEqual([
      undefined,
      null,
      null,
    ])
    const text = (await roomText(name)).replaceAll("y", "")
    expect(text).toBe("x".repeat(999) + "z".repeat(300))
  })

  test("only grows by someone who deletes loose characters, up to what the room opens", async () => {
    const name = wiki()
    const ana = await filled(name, 20_000)
    await limits(name, { stateBytes: 20_000, openBytes: 60_000 })
    ana.push(holes(ana.doc, 2_000))
    await ana.saved()
    expect(await sizeOf(name)).toBeGreaterThan(1.5 * 20_000)
    ana.push(holes(ana.doc, 9_000))
    expect(await ana.refusal()).toMatchObject({ code: "full" })
    expect(await sizeOf(name)).toBeLessThan(60_000)
  })

  test("has some slack for someone who replaces one text with another", async () => {
    const name = wiki()
    const ana = await filled(name, 20_000)
    ana.doc.transact(() => {
      ana.body.delete(0, 100)
      ana.body.insert(0, "y".repeat(1_000))
    })
    await ana.saved()
    expect(ana.refused).toBeUndefined()
    ana.type("z")
    expect(await ana.refusal()).toMatchObject({ code: "full" })
  })

  test("does not count again what was already deleted one day, which whoever comes back always brings", async () => {
    const name = wiki()
    const ana = await filled(name, 1_000_000)
    ana.push(holes(ana.doc, 5_000))
    await ana.saved()
    ana.leave()
    const near = await DocPeer.join(name, "user:bia")
    near.leave()
    near.type("z")
    await limits(name, { stateBytes: (await sizeOf(name)) + 200 })
    const back = await DocPeer.join(name, "user:bia", { state: near.state })
    expect(back.refused).toBeUndefined()
    expect(await roomText(name)).toMatch(/z$/)
  })

  test("through the API, answers 413", async () => {
    const name = wiki()
    await filled(name, 20_000)
    expect(await agentWrites(name, "more")).toEqual({
      status: 413,
      body: { code: "full" },
    })
  })

  test("is not confused by the sum of the edits, which goes over the real size", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    await limits(name, { stateBytes: 4_000 })
    ana.type("a".repeat(1_000))
    await ana.saved()
    expect(ana.refused).toBeUndefined()
    expect(await sizeOf(name)).toBeLessThan(2_000)
  })
})

describe("the notice that the page is full", () => {
  const big = "z".repeat(5_000)
  const block = (doc: Y.Doc) => {
    const image = new Y.XmlElement("image")
    image.setAttribute("src", big)
    doc.getXmlFragment(FIELD).push([image])
  }
  const dropLast = (doc: Y.Doc) => {
    const root = doc.getXmlFragment(FIELD)
    root.delete(root.length - 1, 1)
  }
  const heavy: [string, (doc: Y.Doc) => void, (doc: Y.Doc) => void][] = [
    ["the figure", block, dropLast],
    [
      "the attribute",
      (doc) => blockOf(doc).setAttribute("background", big),
      (doc) => blockOf(doc).removeAttribute("background"),
    ],
    [
      "the mark",
      (doc) => bodyOf(doc).format(0, 5, { link: { href: big } }),
      (doc) => bodyOf(doc).format(0, 5, { link: null }),
    ],
  ]

  test.each(heavy)(
    "vanishes when what took the space was %s",
    async (_, put, take) => {
      const name = wiki()
      const ana = await filled(name, 25_200)
      ana.doc.transact(() => put(ana.doc))
      await ana.saved()
      expect(blockedOf(ana)).toEqual([null, "full"])
      ana.doc.transact(() => take(ana.doc))
      await until(() => ana.page?.blocked === null, "unblocked")
      ana.type("back again")
      await ana.saved()
      expect(ana.refused).toBeUndefined()
    },
  )

  test("vanishes with the block that only had characters already deleted", async () => {
    const name = wiki()
    const ana = await filled(name, 100_000)
    append("")(ana.doc)
    await ana.saved()
    const letters = backwards(50, 1_000, { within: linesId(ana.doc, 1) })
    for (const update of [letters, erasing(50, [[0, 1_000]])]) {
      const call = editCall(update, { actor: "user:bia", by: undefined })
      expect((await callEdit(name, call)).status).toBe(200)
    }
    await limits(name, { stateBytes: await sizeOf(name) })
    ana.body.delete(0, 1)
    await until(() => ana.page?.blocked === "full", "blocked")
    dropLast(ana.doc)
    await until(() => ana.page?.blocked === null, "unblocked")
  })

  test("comes out near the limit, vanishes with slack, and does not flicker in between", async () => {
    const name = wiki()
    const ana = await filled(name, 21_000)
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    ana.body.insert(0, "y".repeat(900))
    await ana.saved()
    expect(blockedOf(ana)).toEqual([null, "full"])
    expect(leo.page).toMatchObject({ write: false, blocked: "full" })
    ana.body.delete(0, 200)
    ana.body.insert(0, "w".repeat(100))
    await ana.saved()
    expect(blockedOf(ana)).toEqual([null, "full"])
    ana.body.delete(0, 700)
    await ana.saved()
    await until(() => leo.page?.blocked === null, "unblocked")
    expect(blockedOf(ana)).toEqual([null, "full", null])
    expect(errors(name, "doc-blocked")).toEqual([
      expect.objectContaining({ code: "full" }),
    ])
  })

  test("waits for whoever arrives, and is not repeated when the room sleeps", async () => {
    const name = wiki()
    const ana = await filled(name, 20_000)
    ana.body.delete(0, 1)
    await until(() => ana.page?.blocked === "full", "blocked")
    // Without it, the room would wake asking Ana for the edit, with the limits it is born with.
    await ana.saved()
    await evictDurableObject(stubOf(name))
    await limits(name, { stateBytes: 20_000 })
    const bia = await DocPeer.join(name, "user:bia")
    expect(blockedOf(bia)).toEqual(["full"])
    expect(errors(name, "doc-blocked")).toHaveLength(1)
  })
})

describe("the full day", () => {
  const spent = { maxDayBytes: 100 }

  test("allows entering with what is already saved and deleting, but not writing", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.typeInRows("first")
    await ana.saved()
    await limit(name, spent)
    const again = await DocPeer.join(name, "user:ana", { state: ana.state })
    expect(again.page?.blocked).toBe("day")
    again.body.delete(0, 1)
    await again.saved()
    expect(await roomText(name)).toBe("irst")
    again.type("x")
    expect(await again.refusal()).toMatchObject({ code: "day" })
    expect([ana.closed, again.closed]).toEqual([null, null])
    expect(await agentWrites(name, "more")).toEqual({
      status: 413,
      body: { code: "day" },
    })
    expect(errors(name, "day-full")).toHaveLength(1)
  })

  test("also applies to someone who replaces a long text with a short one", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "x".repeat(1_000))
    await ana.saved()
    await limit(name, spent)
    ana.doc.transact(() => {
      ana.body.delete(0, 1_000)
      ana.body.insert(0, "y".repeat(100))
    })
    expect(await ana.refusal()).toMatchObject({ code: "day" })
    expect(await roomText(name)).toBe("x".repeat(1_000))
  })

  test("is still full after the room crashes, with the API down", async () => {
    const name = wiki()
    api.sync = "down"
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "x".repeat(2_000))
    await ana.saved()
    await abort(name)
    await limit(name, { maxDayBytes: 2_100 })
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    back.body.insert(0, "y".repeat(200))
    expect(await back.refusal()).toMatchObject({ code: "day" })
  })

  test("because of a conversation, is still full for the doc when the room wakes", async () => {
    const name = wiki()
    // The doc opens first, and has the lower number.
    const ana = await DocPeer.join(name)
    const bia = await RawTab.enter(name, "user:bia", `conversation=${CHAT}`)
    bia.post(CHAT, "hi")
    // According to the room: on hearing the answer of the API, it writes the count changed below.
    await until(async () => (await info(name, CHAT_BLOCK)).acked, "delivered")
    // How much the conversation wrote today, as the delivery keeps it.
    const day = Math.floor(Date.now() / 86_400_000)
    const spent = JSON.stringify([day, 50_000_001, 1])
    await inside(name, (sql) =>
      sql.exec("UPDATE meta SET v = ? WHERE k = '2.spent'", spent),
    )
    await evictDurableObject(stubOf(name))
    await within(name, (o) => o.sweep())
    await until(() => ana.page?.blocked === "day", "blocked")
    const before = ana.pages.length
    await evictDurableObject(stubOf(name))
    ana.here({ at: 1 })
    await until(async () => (await infoOf(name)).blocks.doc?.loaded, "awake")
    expect(ana.pages.slice(before)).toEqual([])
    expect(errors(name, "doc-blocked")).toHaveLength(1)
  })

  test("accepts edits again the next day, and tells whoever left the tab open", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.typeInRows("first")
    await ana.saved()
    await limit(name, spent)
    ana.body.delete(0, 1)
    await until(() => ana.page?.blocked === "day", "blocked")
    await within(name, (o) => {
      o.log.day--
      o.sweep()
    })
    await until(() => ana.page?.blocked === null, "unblocked")
    ana.type("!")
    await ana.saved()
    expect(ana.refused).toBeUndefined()
  })
})

test("deleting on a full page through the API passes too", async () => {
  const name = wiki()
  const ana = await filled(name, 20_000)
  const rows = await rowsOf(name)
  const update = editOn(ana.doc, (d) => bodyOf(d).delete(0, 5_000))
  expect((await callEdit(name, editCall(update))).status).toBe(200)
  expect(await rowsOf(name)).toBe(rows + 1)
})
