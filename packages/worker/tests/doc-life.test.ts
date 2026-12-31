import {
  type BlockState,
  DOC,
  fromBase64,
  toBase64,
} from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  append,
  authors,
  blockOf,
  bodyOf,
  cool,
  DocPeer,
  docOf,
  editOn,
  FIELD,
  pageWith,
  roomText,
  stateOf,
  Y,
} from "./doc-peer.ts"
import {
  type FakeApi,
  info,
  inside,
  internal,
  mockApi,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const bytes = (doc: Y.Doc) => toBase64(Y.encodeStateAsUpdate(doc))
const template = (doc: Y.Doc, editor = 0) => ({
  upto: 0,
  data: bytes(doc),
  editor,
})
const NOTHING: BlockState = {
  last: 0,
  snapshot: null,
  entries: [],
  clients: [],
}

/** What the API returns for a cold room, in place of what its log would say. */
const returns = (state: Partial<BlockState>) =>
  api.on.set("state", () => Response.json({ ...NOTHING, ...state }))

/** The doc does not open, and the person stays in the room. */
async function refusedAt(name: string) {
  const ana = await DocPeer.open(name, "user:ana")
  await until(() => ana.order.length === 2, "answered")
  expect(ana.order).toEqual(["init", "shut"])
  expect(ana.json.find((f) => f.t === "shut")).toEqual({
    ...{ t: "shut", block: DOC, code: "unavailable" },
  })
  expect(ana.closed).toBeNull()
  ana.leave()
  // For a second the room refuses without asking the API again.
  await wait(1_100)
}

describe("a new page", () => {
  test("starts with an empty entry from the room, and the field with one block from the room, only once", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const { gen } = ana.page ?? {}
    expect(blockOf(ana.doc).nodeName).toBe("paragraph")
    expect(blockOf(ana.doc)._item?.id.client).toBe(gen)
    ana.leave()
    await until(() => api.log(name).length === 2, "delivered")
    const line = { kind: "update", actor: "system:realtime", by: null }
    expect(api.log(name)).toMatchObject([
      { ...line, seq: 1, binds: [gen] },
      { ...line, seq: 2, binds: null },
    ])
    const [founder] = api.log(name)
    const { structs, ds } = Y.decodeUpdate(fromBase64(founder?.data ?? ""))
    expect([structs.length, ds.clients.size]).toEqual([0, 0])
    await cool(name)
    const back = await DocPeer.join(name)
    expect(back.page?.gen).toBe(gen)
    expect(back.doc.getXmlFragment(FIELD).length).toBe(1)
    expect((await info(name)).seq).toBe(2)
  })

  test("from a template that the API keeps, comes with it and without another block", async () => {
    const name = wiki()
    returns({ snapshot: template(pageWith("Title", "Body"), 3) })
    const ana = await DocPeer.join(name, "user:ana", { editor: 3 })
    expect(ana.text).toBe("Title\nBody")
    expect(ana.page).toMatchObject({ write: true, editor: 3 })
    expect((await info(name)).seq).toBe(1)
    await until(() => api.log(name).length === 1, "delivered")
    const { gen } = ana.page ?? {}
    expect(gen).toBeGreaterThan(0)
    expect(api.log(name)).toMatchObject([
      { actor: "system:realtime", binds: [gen] },
    ])
    ana.type("!")
    await ana.saved()
    expect(await roomText(name)).toBe("Title!\nBody")
  })

  test("by the hands of an agent, before anyone opens it, keeps what the agent wrote", async () => {
    const name = wiki()
    const update = editOn(await docOf(name), append("from the agent"))
    const res = await internal(name, "edit", {
      op: "op-1",
      actor: "agent:writer",
      by: "user:ana",
      name: "Writer",
      iat: Date.now(),
      editor: 0,
      update: toBase64(update),
    })
    expect(res.status).toBe(200)
    const ana = await DocPeer.join(name)
    expect(ana.text).toBe("from the agent")
  })
})

describe("a room that went cold", () => {
  test("comes back from the API's log with the doc, the authors and the count", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi world")
    await ana.saved()
    const { seq } = await info(name)
    ana.leave()
    await cool(name)
    const bia = await DocPeer.join(name, "user:bia")
    expect(bia.text).toBe("hi world")
    bia.type("!")
    await bia.saved()
    await until(() => api.log(name).length === seq + 1, "delivered")
    expect(authors(api.log(name))).toEqual({
      "user:ana": "hi world",
      "user:bia": "!",
    })
  })

  test("remembers who each clientID belongs to", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    ana.leave()
    await cool(name)
    const mal = await DocPeer.join(name, "user:mal")
    mal.push(editOn(mal.doc, append("invasion"), ana.doc.clientID))
    expect(await mal.refusal()).toMatchObject({ code: "conflict" })
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    back.push(editOn(back.doc, append("mine"), ana.doc.clientID))
    await back.saved()
    expect([back.refused, back.closed]).toEqual([undefined, null])
  })

  test("does not change the repeated format that came in the entries", async () => {
    const name = wiki()
    const doc = pageWith("title")
    const bold = () =>
      editOn(doc, (d) => bodyOf(d).format(0, 6, { bold: true }))
    const rows = [Y.encodeStateAsUpdate(doc), bold(), bold()]
    returns({
      last: 3,
      entries: rows.map((data, i) => ({
        ...{ seq: i + 1, kind: "update", actor: "user:ana", by: null, at: 1 },
        ...{ binds: null, data: toBase64(data) },
      })),
    })
    const { data } = await stateOf(name)
    expect(Y.decodeUpdate(fromBase64(data)).ds.clients.size).toBe(0)
  })

  test("with an edit that nobody delivered, gets it from whoever comes back", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("common")
    await ana.saved()
    ana.leave()
    ana.type(" far")
    await cool(name)
    const bia = await DocPeer.join(name, "user:bia")
    bia.type(" near")
    await bia.saved()
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    await until(() => back.text === bia.text, "equal")
    expect(bia.text).toHaveLength("common far near".length)
    await until(
      () => authors(api.log(name))["user:ana"] === "common far",
      "authorship",
    )
  })

  test("keeps an entry of a type it does not know, and leaves it aside", async () => {
    const name = wiki()
    const doc = pageWith("text")
    const line = { actor: "user:ana", by: null, at: 1, binds: null }
    returns({
      last: 3,
      entries: [
        { ...line, seq: 1, kind: "update", data: bytes(doc) },
        { ...line, seq: 2, kind: "comment", data: btoa("nothing from Yjs") },
        { ...line, seq: 3, kind: "editor", data: btoa("7") },
      ],
      clients: [[doc.clientID, "user:ana"]],
    })
    const ana = await DocPeer.join(name, "user:ana", { editor: 7 })
    expect(ana.text).toBe("text")
    expect(ana.page).toMatchObject({ write: true, editor: 7 })
    const kinds = await inside(name, (sql) =>
      sql.exec("SELECT kind FROM log ORDER BY id").toArray(),
    )
    // The last one is the room's, which had not entered this document yet.
    expect(kinds.map((r) => r.kind)).toEqual([
      ...["update", "comment", "editor", "update"],
    ])
  })
})

describe("a damaged state", () => {
  const entry = (data: string) => ({
    seq: 1,
    kind: "update",
    actor: "user:ana",
    by: null,
    at: 1,
    binds: null,
    data,
  })
  const holed = () => {
    const doc = pageWith("a")
    return toBase64(editOn(doc, append("b"), doc.clientID))
  }
  const cases: [string, () => Partial<BlockState>][] = [
    ["a snapshot that is not from Yjs", () => ({ snapshot: junk() })],
    [
      "a cut entry",
      () => ({
        last: 1,
        entries: [entry(bytes(pageWith("whole")).slice(0, 24))],
      }),
    ],
    [
      "an entry that depends on another that did not come",
      () => ({ last: 1, entries: [entry(holed())] }),
    ],
  ]
  const junk = () => ({ upto: 0, data: btoa("junk"), editor: 0 })

  test.each(cases)(
    "%s: the page does not open, and nothing of it stays",
    async (_, state) => {
      const name = wiki()
      returns(state())
      await refusedAt(name)
      expect((await info(name)).loaded).toBe(false)
      api.on.clear()
      const ana = await DocPeer.join(name)
      ana.type("ok")
      await ana.saved()
      expect(await roomText(name)).toBe("ok")
      await until(() => api.log(name).length === 4, "delivered")
    },
  )

  test("without the first entries does not open either, even with the others readable", async () => {
    const name = wiki()
    const later = { ...entry(bytes(pageWith("second"))), seq: 2 }
    returns({ last: 2, entries: [later] })
    await refusedAt(name)
    expect((await info(name)).loaded).toBe(false)
    returns({
      last: 2,
      snapshot: { ...template(pageWith("first")), upto: 1 },
      entries: [later],
    })
    const ana = await DocPeer.join(name)
    expect(ana.text.split("\n").toSorted()).toEqual(["first", "second"])
  })

  test("or one that does not fit in memory does not open either", async () => {
    const name = wiki()
    returns({ snapshot: template(pageWith("x".repeat(4_100_000))) })
    await refusedAt(name)
    returns({ snapshot: template(pageWith("x".repeat(3_900_000))) })
    const ana = await DocPeer.join(name)
    expect(ana.text).toHaveLength(3_900_000)
  })
})
