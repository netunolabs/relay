import { evictDurableObject } from "cloudflare:test"
import { Close, DOC, MAX_FIELDS, sumOf } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Page } from "../src/doc/page.ts"
import { Weight } from "../src/doc/weight.ts"
import {
  append,
  blockOf,
  bodyOf,
  callEdit,
  cool,
  DocPeer,
  docOf,
  editCall,
  editOn,
  limits,
  pageWith,
  replay,
  roomText,
  rootsOf,
  rowsOf,
  snapshotIn,
  stateOf,
  textOf,
  Y,
} from "./doc-peer.ts"
import {
  dial,
  type FakeApi,
  info,
  limit,
  mockApi,
  stubOf,
  ticket,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

const BOTH = ["title", "body"]

const openField = (peer: DocPeer, field: string, seed = "paragraph") =>
  peer.send(JSON.stringify({ t: "field", field, seed }))

const lengthOf = (doc: Y.Doc, field: string) => doc.getXmlFragment(field).length

/** Who the only block of a field belongs to. */
function planterOf(doc: Y.Doc, field: string) {
  expect(lengthOf(doc, field)).toBe(1)
  return blockOf(doc, 0, field)._item?.id.client
}

/** The clientID of the room, according to each entry that claims to have one. */
const foundersOf = (name: string) =>
  api
    .log(name)
    .flatMap((e) => (e.actor === "system:realtime" && e.binds ? e.binds : []))

const delivered = (name: string) =>
  until(async () => (await info(name)).pending === 0, "delivered")

const shows = (peer: DocPeer, field: string, text: string) =>
  until(() => textOf(peer.doc, field) === text, `${field}: ${text}`)

describe("title and body in the same room", () => {
  test("do not touch each other: writing, formatting and deleting in one leaves the other the same", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", { fields: BOTH })
    const bia = await DocPeer.join(name, "user:bia", { fields: BOTH })
    bodyOf(ana.doc, "title").insert(0, "Title")
    bodyOf(bia.doc, "body").insert(0, "Body")
    for (const peer of [ana, bia]) {
      await shows(peer, "title", "Title")
      await shows(peer, "body", "Body")
    }
    const body = bia.doc.getXmlFragment("body").toString()
    bodyOf(ana.doc, "title").format(0, 3, { bold: true })
    await until(() => textOf(bia.doc, "title").includes("<bold>"), "bold")
    ana.doc.getXmlFragment("title").delete(0, 1)
    await until(() => !lengthOf(bia.doc, "title"), "erased")
    expect(bia.doc.getXmlFragment("body").toString()).toBe(body)
    await ana.saved()
    expect((await stateOf(name)).text).toEqual({ body: "Body" })
  })

  test("both go in the state, in the snapshot and in the sum, and come back from the cold", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", { fields: BOTH })
    bodyOf(ana.doc, "title").insert(0, "Title")
    bodyOf(ana.doc, "body").insert(0, "Body")
    await ana.saved()
    const text = { title: "Title", body: "Body" }
    expect((await stateOf(name)).text).toEqual(text)
    await limits(name, { compactMs: 0 })
    const { seq } = await info(name)
    await until(async () => (await snapshotIn(name)).sent === seq, "sent")
    expect(api.snapshots.get(name)?.text).toEqual(text)
    const sums = () => ana.json.filter((f) => f.t === "sum").map((f) => f.sum)
    await until(() => sums().at(-1) === sumOf(rootsOf(ana.doc)), "sum")
    const before = sums().at(-1)
    bodyOf(ana.doc, "title").insert(6, "!")
    await until(() => sums().at(-1) === sumOf(rootsOf(ana.doc)), "other sum")
    expect(sums().at(-1)).not.toBe(before)
    ana.leave()
    await cool(name)
    const bia = await DocPeer.join(name, "user:bia", { fields: BOTH })
    expect(BOTH.map((f) => textOf(bia.doc, f))).toEqual(["Title!", "Body"])
    expect(bia.restarts).toBe(0)
  })

  test("written offline by one person, go in each to its own", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", { fields: BOTH })
    ana.leave()
    bodyOf(ana.doc, "title").insert(0, "T")
    bodyOf(ana.doc, "body").insert(0, "C")
    await DocPeer.join(name, "user:ana", { fields: BOTH, state: ana.state })
    expect((await stateOf(name)).text).toEqual({ title: "T", body: "C" })
    await delivered(name)
    const doc = replay(api.log(name))
    expect(BOTH.map((f) => textOf(doc, f))).toEqual(["T", "C"])
  })
})

describe("a field that does not exist yet", () => {
  test("gets a block from the room, the same one for two people at the same time", async () => {
    const name = wiki()
    const [ana, bia] = await Promise.all([
      DocPeer.join(name, "user:ana", { fields: ["title"] }),
      DocPeer.join(name, "user:bia", { fields: ["title"] }),
    ])
    for (const peer of [ana, bia, ana, bia]) openField(peer, "body", "heading")
    for (const { doc } of [ana, bia])
      await until(() => lengthOf(doc, "body"), "created")
    bodyOf(ana.doc, "body").insert(0, "a")
    bodyOf(bia.doc, "body").insert(0, "b")
    await until(
      () =>
        textOf(ana.doc, "body") === textOf(bia.doc, "body") &&
        textOf(ana.doc, "body").length === 2,
      "equal",
    )
    const doc = await docOf(name)
    const { gen } = ana.page ?? {}
    expect(gen).toBeGreaterThan(0)
    expect(BOTH.map((f) => planterOf(doc, f))).toEqual([gen, gen])
    expect(BOTH.map((f) => blockOf(doc, 0, f).nodeName)).toEqual([
      ...["paragraph", "heading"],
    ])
    await delivered(name)
    expect(foundersOf(name)).toEqual([gen])
    // The room, the two fields and the two characters.
    expect(await rowsOf(name)).toBe(5)
  })

  test("is not created again after the room sleeps, goes cold and comes back", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", { fields: ["title"] })
    const { gen } = ana.page ?? {}
    await evictDurableObject(stubOf(name))
    openField(ana, "title")
    openField(ana, "body")
    await until(() => lengthOf(ana.doc, "body"), "created")
    expect(await rowsOf(name)).toBe(3)
    ana.leave()
    await cool(name)
    const bia = await DocPeer.join(name, "user:bia", { fields: BOTH })
    for (const field of [...BOTH, "notes"]) openField(bia, field)
    await until(() => lengthOf(bia.doc, "notes"), "created")
    expect(bia.page?.gen).toBe(gen)
    const doc = await docOf(name)
    for (const field of [...BOTH, "notes"])
      expect(planterOf(doc, field)).toBe(gen)
    await delivered(name)
    expect(foundersOf(name)).toEqual([gen])
    expect((await info(name)).seq).toBe(4)
  })

  test("deleted entirely, gets another block, and whoever reconnects sees only one", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("some")
    ana.doc.getXmlFragment("body").delete(0, 1)
    await ana.saved()
    openField(ana, "body")
    await until(() => lengthOf(ana.doc, "body"), "created again")
    ana.type("back")
    await ana.saved()
    ana.leave()
    await cool(name)
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    expect(back.text).toBe("back")
    expect(planterOf(await docOf(name), "body")).toBe(back.page?.gen)
  })

  test("is not created by a read-only person, an old editor, or someone who did not open the doc", async () => {
    const name = wiki()
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    expect(leo.order).toEqual(["init", "doc", "all"])
    openField(leo, "body")
    expect(await leo.out()).toEqual({
      ...{ code: Close.forbidden, reason: "read only" },
    })
    const bare = await dial(name, await ticket(name, "user:bia"))
    bare.accept()
    bare.send(JSON.stringify({ t: "field", field: "body", seed: "paragraph" }))
    const raised = editOn(await docOf(name), append("new", "other"))
    await callEdit(name, editCall(raised, { editor: 2 }))
    const old = await DocPeer.join(name, "user:caio", { editor: 1 })
    openField(old, "body")
    await wait(100)
    expect(old.closed).toBeNull()
    expect((await stateOf(name)).text).toEqual({ other: "new" })
    expect(lengthOf(await docOf(name), "body")).toBe(0)
    // The room's entry, the editor version and the edit.
    expect(await rowsOf(name)).toBe(3)
  })

  test.each([
    ["without a name", { seed: "paragraph" }],
    ["with an invalid name", { field: "a b", seed: "paragraph" }],
    ["without the block", { field: "body" }],
    ["with an invalid block", { field: "body", seed: "<p>" }],
  ])("asked for %s, closes whoever asked", async (_, asked) => {
    const ana = await DocPeer.join(wiki())
    ana.send(JSON.stringify({ t: "field", ...asked }))
    expect(await ana.out()).toMatchObject({ code: Close.bad_message })
  })
})

describe("planting in a huge doc", () => {
  /** Ten thousand loose characters: each one is one more piece to reread. */
  function pageOf(count: number) {
    const doc = pageWith("a")
    for (let i = 0; i < count; i++) bodyOf(doc).insert(0, "a")
    return new Page([Y.encodeStateAsUpdate(doc)])
  }

  test("does not reread the doc, and the count of what it weighs stays right", () => {
    const page = pageOf(10_000)
    const before = page.effort
    page.plant("title", "heading", 7)
    expect(page.effort - before).toBeLessThan(10)
    const real = new Weight(page.doc)
    expect(page.weight.items).toBe(real.items)
    expect(page.weight.exceeds(real.measure() - 1)).toBe(true)
    expect(page.weight.exceeds(real.measure())).toBe(false)
  })
})

describe("the full doc", () => {
  test("still lets a field be created", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("a".repeat(500))
    await ana.saved()
    await limits(name, { stateBytes: 400 })
    ana.body.delete(0, 1)
    await until(() => ana.page?.blocked === "full", "blocked")
    openField(ana, "title")
    await until(() => lengthOf(ana.doc, "title"), "created")
    expect(planterOf(await docOf(name), "title")).toBe(ana.page?.gen)
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    bodyOf(ana.doc, "title").insert(0, "x")
    expect(await ana.refusal()).toMatchObject({ code: "full" })
  })

  // Above what the room opens, the extra field would lock the doc once the room went cold.
  test("at the size the room still opens, does not: only the field is refused, until someone deletes", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("a".repeat(2_000))
    await ana.saved()
    await limits(name, { stateBytes: 1_000, openBytes: 2_000 })
    openField(ana, "title")
    expect(await ana.refusal()).toEqual({
      ...{ t: "refused", block: DOC, field: "title", code: "limited" },
    })
    ana.body.delete(0, 1_500)
    await ana.saved()
    openField(ana, "title")
    await until(() => lengthOf(ana.doc, "title"), "created")
    expect(ana.closed).toBeNull()
  })

  test("because of the day, does too", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("first")
    await ana.saved()
    await limit(name, { maxDayBytes: 10 })
    openField(ana, "title")
    await until(() => lengthOf(ana.doc, "title"), "created")
    expect(planterOf(await docOf(name), "title")).toBe(ana.page?.gen)
    bodyOf(ana.doc, "title").insert(0, "x")
    expect(await ana.refusal()).toMatchObject({ code: "day" })
  })

  test("but the field that was emptied does not come back: in a loop, it would write forever", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("first")
    await ana.saved()
    await limit(name, { maxDayBytes: 10 })
    ana.doc.getXmlFragment("body").delete(0, 1)
    await ana.saved()
    const rows = await rowsOf(name)
    openField(ana, "body")
    expect(await ana.refusal()).toEqual({
      ...{ t: "refused", block: DOC, field: "body", code: "limited" },
    })
    expect(await rowsOf(name)).toBe(rows)
  })
})

// Yjs keeps the name of a field forever, and deleting what is in the field does not remove it.
test("a new name is refused when there have already been too many, and the earlier ones still work", async () => {
  const name = wiki()
  const ana = await DocPeer.join(name)
  ana.type("text")
  await ana.saved()
  await limits(name, { names: 2 })
  openField(ana, "title")
  await until(() => lengthOf(ana.doc, "title"), "created")
  ana.doc.getXmlFragment("title").delete(0, 1)
  await ana.saved()
  openField(ana, "summary")
  expect(await ana.refusal()).toEqual({
    ...{ t: "refused", block: DOC, field: "summary", code: "limited" },
  })
  openField(ana, "title")
  await until(() => lengthOf(ana.doc, "title"), "created again")
  expect(ana.closed).toBeNull()
})

describe(`${MAX_FIELDS} fields with content`, () => {
  const names = Array.from({ length: MAX_FIELDS }, (_, i) => `f${i}`)

  /** All already written, and Ana with the first one open. */
  async function crowded(name: string) {
    const all = (doc: Y.Doc) => {
      for (const field of names) append("x", field)(doc)
    }
    const update = editOn(await docOf(name), all)
    expect((await callEdit(name, editCall(update))).status).toBe(200)
    return DocPeer.join(name, "user:ana", { fields: ["f0"] })
  }

  test("refuse only the extra field, and the connection keeps editing the others", async () => {
    const name = wiki()
    const ana = await crowded(name)
    openField(ana, "extra")
    expect(await ana.refusal()).toEqual({
      ...{ t: "refused", block: DOC, field: "extra", code: "limited" },
    })
    bodyOf(ana.doc, "f0").insert(1, "y")
    await ana.saved()
    expect(await roomText(name, "f0")).toBe("xy")
    expect(ana.closed).toBeNull()
    expect(lengthOf(await docOf(name), "extra")).toBe(0)
    ana.doc.getXmlFragment("f1").delete(0, 1)
    await ana.saved()
    openField(ana, "extra")
    await until(() => lengthOf(ana.doc, "extra"), "created")
  })

  test("refuse the edit that brings another", async () => {
    const name = wiki()
    const ana = await crowded(name)
    const rows = await rowsOf(name)
    append("one more", "extra")(ana.doc)
    expect(await ana.refusal()).toEqual({
      ...{ t: "refused", block: DOC, n: ana.sent, code: "shape" },
    })
    expect(await rowsOf(name)).toBe(rows)
  })

  // In a field that already had something, what gets in only names the deleted neighbor, and not
  // the field.
  test("also refuse the one that goes back to a field that was emptied", async () => {
    const name = wiki()
    const ana = await crowded(name)
    ana.doc.getXmlFragment("f1").delete(0, 1)
    await ana.saved()
    openField(ana, "extra")
    await until(() => lengthOf(ana.doc, "extra"), "created")
    append("back again", "f1")(ana.doc)
    expect(await ana.refusal()).toMatchObject({ n: ana.sent, code: "shape" })
    expect(await roomText(name, "f1")).toBe("")
    const bia = await DocPeer.join(name, "user:bia", { fields: ["f0"] })
    bodyOf(bia.doc, "f0").insert(1, "z")
    await bia.saved()
    expect(bia.refused).toBeUndefined()
  })
})
