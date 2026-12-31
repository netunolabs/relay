import { evictDurableObject } from "cloudflare:test"
import { Close, packDoc, packOpen } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  agentWrites,
  append,
  cool,
  DocPeer,
  editOn,
  limits,
  roomText,
  rowsOf,
  stateOf,
  Y,
} from "./doc-peer.ts"
import {
  type FakeApi,
  info,
  internal,
  mockApi,
  stubOf,
  until,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const setEditor = async (name: string, editor: unknown) => {
  const res = await internal(name, "editor", { editor })
  return { status: res.status, body: await res.json() }
}
const at = (editor: number) => ({ editor })
const raises = (name: string) =>
  api
    .log(name)
    .filter((e) => e.kind === "editor")
    .map((e) => [e.actor, atob(e.data)])

const since = (peer: DocPeer, count: number) => peer.order.slice(count)

describe("the first edit from a new editor", () => {
  test("locks the old tabs before they see the edit", async () => {
    const name = wiki()
    const old = await DocPeer.join(name, "user:ana", at(1))
    const fresh = await DocPeer.join(name, "user:bia", at(2))
    expect([old.page?.editor, fresh.page?.editor]).toEqual([0, 0])
    old.type("a")
    await fresh.shows("a")
    expect(old.page).toMatchObject({ write: true, editor: 1 })
    const [before, mine] = [old.order.length, fresh.order.length]
    fresh.type("b")
    await old.shows("ab")
    expect(since(old, before)).toEqual(["doc", "edit"])
    expect(since(fresh, mine)).toEqual(["doc"])
    expect(old.page).toMatchObject({ write: false, editor: 2 })
    expect(fresh.page).toMatchObject({ write: true, editor: 2 })
    await until(() => raises(name).length === 2, "delivered")
    expect(raises(name)).toEqual([
      ["user:ana", "1"],
      ["user:bia", "2"],
    ])
  })

  test("when refused, locks nobody", async () => {
    const name = wiki()
    const old = await DocPeer.join(name, "user:ana", at(1))
    const fresh = await DocPeer.join(name, "user:bia", at(9))
    fresh.push(editOn(fresh.doc, (doc) => doc.getText("other").insert(0, "x")))
    await fresh.refusal()
    old.type("a")
    await old.saved()
    expect(old.page).toMatchObject({ write: true, editor: 1 })
  })

  test("from someone who only reconnects, with nothing new, does not either", async () => {
    const name = wiki()
    const old = await DocPeer.join(name, "user:ana", at(1))
    old.type("a")
    await old.saved()
    const fresh = await DocPeer.join(name, "user:bia", at(9))
    fresh.push(fresh.state, "all")
    await fresh.saved()
    expect((await stateOf(name)).editor).toBe(1)
    expect(old.page?.write).toBe(true)
  })

  test("when it comes from the API, locks just the same", async () => {
    const name = wiki()
    const old = await DocPeer.join(name, "user:ana", at(1))
    expect((await agentWrites(name, "new", at(3))).status).toBe(200)
    await old.shows("\nnew")
    expect(old.page).toMatchObject({ write: false, editor: 3 })
  })
})

describe("a tab with the old editor", () => {
  test("keeps reading, and what it writes is ignored without closing", async () => {
    const name = wiki()
    await setEditor(name, 5)
    const old = await DocPeer.join(name, "user:ana", at(4))
    expect(old.order).toEqual(["init", "doc", "all"])
    const fresh = await DocPeer.join(name, "user:bia", at(5))
    await until(() => old.order.at(-1) === "edit", "the field is created")
    const rows = await rowsOf(name)
    old.type("x")
    old.push(old.state, "all")
    old.here({ cursor: 1 })
    await until(() => fresh.people.get(old.me)?.state, "still here")
    expect(await rowsOf(name)).toBe(rows)
    expect([old.savedUpTo, old.refused, old.closed]).toEqual([
      0,
      undefined,
      null,
    ])
    fresh.type("reads")
    await until(() => old.text.includes("reads"), "reads")
  })

  test("that does not say its version counts as zero, and an open with no place for the version cannot be read", async () => {
    const name = wiki()
    await setEditor(name, 1)
    const ana = await DocPeer.join(name)
    expect(ana.page?.write).toBe(false)
    ana.send(packDoc("open", 2, new Uint8Array([1])))
    expect(await ana.out()).toMatchObject({ code: Close.bad_message })
  })
})

describe("the highest version that the ticket recognizes", () => {
  const seen = (browser: number, ticket: number) => ({
    editor: browser,
    claims: { editor: ticket },
  })

  test.each([
    [5, 2, false],
    [2, 5, false],
    [5, 3, true],
    [3, 5, true],
  ])(
    "browser at %i and ticket at %i, in a doc at 3: the lower one counts",
    async (browser, ticket, write) => {
      const name = wiki()
      await setEditor(name, 3)
      const ana = await DocPeer.join(name, "user:ana", seen(browser, ticket))
      expect(ana.page).toMatchObject({ write, editor: 3 })
    },
  )

  test("holds back a person who claims one that does not exist: they write, and nobody is locked", async () => {
    const name = wiki()
    const mal = await DocPeer.join(name, "user:mal", seen(65_535, 3))
    const ana = await DocPeer.join(name, "user:ana", seen(3, 3))
    mal.type("a")
    await ana.shows("a")
    await evictDurableObject(stubOf(name))
    mal.send(
      packOpen({ n: 2, editor: 65_535, vector: Y.encodeStateVector(mal.doc) }),
    )
    await until(() => mal.asked === 2, "opened again")
    mal.type("b")
    await ana.shows("ab")
    expect((await stateOf(name)).editor).toBe(3)
    ana.type("c")
    await mal.shows("abc")
    expect([ana.page, mal.page]).toEqual([
      expect.objectContaining({ write: true, editor: 3 }),
      expect.objectContaining({ write: true, editor: 3 }),
    ])
    await until(() => raises(name).length, "delivered")
    expect(raises(name)).toEqual([["user:mal", "3"]])
  })
})

describe("the minimum changed by the API", () => {
  test("goes up and down, with one entry from the room for each time", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", at(3))
    expect(await setEditor(name, 7)).toEqual({ status: 200, body: at(7) })
    await until(() => ana.page?.write === false, "locked")
    expect(await setEditor(name, 7)).toEqual({ status: 200, body: at(7) })
    expect(await setEditor(name, 2)).toEqual({ status: 200, body: at(2) })
    await until(() => ana.page?.write, "unlocked")
    ana.type("a")
    await ana.saved()
    await until(() => raises(name).length === 3, "delivered")
    expect(raises(name)).toEqual([
      ["system:realtime", "7"],
      ["system:realtime", "2"],
      ["user:ana", "3"],
    ])
  })

  test("on the way down, brings what the tab wrote while it was locked", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", at(1))
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    await setEditor(name, 7)
    await until(() => ana.page?.write === false, "locked")
    ana.type("locked")
    await setEditor(name, 0)
    await until(() => ana.asked === 2, "asked again")
    ana.type("!")
    await leo.shows("locked!")
    await ana.saved()
    expect(ana.refused).toBeUndefined()
    expect(leo.asked).toBe(0)
  })

  test("also brings what the room asked for before locking and did not get to read", async () => {
    const name = wiki()
    const far = await DocPeer.join(name, "user:ana", at(1))
    far.leave()
    far.type("from afar")
    const ana = await DocPeer.open(name, "user:ana", {
      editor: 1,
      state: far.state,
    })
    ana.answersAsk = false
    await until(() => ana.asked, "asked")
    await setEditor(name, 7)
    ana.answersAsk = true
    ana.push(ana.state, "all")
    await until(() => ana.page?.write === false, "locked")
    await setEditor(name, 1)
    await until(() => ana.asked === 2, "asked again")
    await until(async () => (await roomText(name)) === "from afar", "caught up")
  })

  test("asks nothing of someone already refused", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name, "user:ana", at(1))
    ana.push(editOn(ana.doc, (doc) => doc.getText("other").insert(0, "x")))
    await ana.refusal()
    await setEditor(name, 7)
    await setEditor(name, 1)
    await until(() => ana.pages.length === 3, "unlocked")
    ana.send(packDoc("edit", 9, editOn(ana.doc, append("x"))))
    ana.here({ cursor: 1 })
    await until(() => ana.people.get(ana.me)?.state, "heard")
    expect(await roomText(name)).toBe("")
    expect(ana.asked).toBe(1)
  })

  test.each([undefined, "3", -1, 65_536, 1.5])(
    "%s is not a version, and answers 400",
    async (editor) => {
      const name = wiki()
      expect(await setEditor(name, editor)).toEqual({
        status: 400,
        body: { code: "bad_request" },
      })
      expect((await stateOf(name)).editor).toBe(0)
    },
  )
})

describe("the minimum", () => {
  test("survives sleep, and a cold room, through the entry or the snapshot", async () => {
    const name = wiki()
    expect((await stateOf(name)).editor).toBe(0)
    await agentWrites(name, "one", at(6))
    await evictDurableObject(stubOf(name))
    expect((await stateOf(name)).editor).toBe(6)
    await cool(name)
    expect((await stateOf(name)).editor).toBe(6)
    await limits(name, { compactMs: 0 })
    const ana = await DocPeer.join(name, "user:ana", at(6))
    ana.type("a")
    await ana.saved()
    const { seq } = await until(async () => {
      const { seq } = await info(name)
      return api.snapshots.get(name)?.upto === seq ? { seq } : null
    }, "snapshot")
    expect(api.snapshots.get(name)).toMatchObject({ editor: 6, upto: seq })
    ana.leave()
    await cool(name)
    const old = await DocPeer.join(name, "user:bia", at(5))
    expect(await rowsOf(name)).toBe(0)
    expect(old.page).toMatchObject({ write: false, editor: 6 })
  })
})
