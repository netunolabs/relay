import { evictDurableObject } from "cloudflare:test"
import {
  Close,
  type DocMessage,
  packOpen,
  readDoc,
  toBase64Url,
} from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Meter } from "../src/room/meter.ts"
import {
  append,
  authors,
  blockOf,
  DocPeer,
  delivered,
  docOf,
  editOn,
  FIELD,
  NEVER,
  pace,
  replay,
  roomText,
  rowsOf,
  textOf,
  Y,
} from "./doc-peer.ts"
import {
  abort,
  dial,
  type FakeApi,
  info,
  mockApi,
  stubOf,
  ticket,
  tweak,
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

const JUNK = new Uint8Array([255, 255, 255, 255])
const malformed = { code: Close.bad_message, reason: "bad message" }

/** Each `all` that is still to reach this tab. */
function answersTo({ ws }: DocPeer): DocMessage[] {
  const answers: DocMessage[] = []
  ws.addEventListener("message", ({ data }) => {
    const message =
      typeof data === "string" ? null : readDoc(new Uint8Array(data))
    if (message?.t === "all") answers.push(message)
  })
  return answers
}

const updates = (name: string) =>
  api.log(name).filter((e) => e.kind === "update")

describe("someone who enters", () => {
  test("gets the init, the page, what is missing and only then the request for what they have", async () => {
    const ana = await DocPeer.join(wiki())
    expect(ana.order).toEqual(["init", "doc", "all", "ask", "edit"])
    expect(ana.page).toEqual({
      t: "doc",
      write: true,
      editor: 0,
      gen: blockOf(ana.doc)._item?.id.client,
      blocked: null,
    })
  })

  test("to read, is asked for nothing", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    expect(leo.text).toBe("hi")
    ana.type("!")
    await leo.shows("hi!")
    expect(leo.order).toEqual(["init", "doc", "all", "edit"])
    expect(leo.page?.write).toBe(false)
  })

  test("with a copy, only gets what changed", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("x".repeat(2_000))
    await ana.saved()
    const { state } = ana
    ana.leave()
    const sizes: number[] = []
    const back = await DocPeer.open(name, "user:ana", { state })
    back.ws.addEventListener("message", ({ data }) => {
      if (typeof data !== "string") sizes.push((data as ArrayBuffer).byteLength)
    })
    await back.ready()
    expect(back.text).toBe("x".repeat(2_000))
    expect(Math.max(...sizes)).toBeLessThan(100)
  })

  test("without the vector in the URL, opens the doc in a frame", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    const bia = await DocPeer.join(name, "user:bia", { bare: true })
    expect(bia.order).toEqual(["init", "doc", "all", "ask"])
    expect(bia.text).toBe("hi")
  })

  test("with a vector that is junk, gets the whole page or leaves, and the room goes on", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia")
    bia.send(packOpen({ n: 2, editor: 0, vector: JUNK }))
    expect(await bia.out()).toEqual(malformed)
    ana.type("continue")
    await ana.saved()
    expect((await info(name)).connections).toBe(1)
    expect(await roomText(name)).toBe("continue")
  })

  test.each([
    ["that is not base64", "%25%25%25"],
    ["that is not an open", "_____w"],
    [
      "with a vector that is junk",
      toBase64Url(packOpen({ n: 1, editor: 0, vector: JUNK })),
    ],
  ])(
    "with a URL %s, leaves without taking anyone along",
    async (_, opening) => {
      const name = wiki()
      const ana = await DocPeer.join(name)
      const token = await ticket(name, "user:bia")
      const ws = await dial(name, token, "https://app.test", `?doc=${opening}`)
      const { promise, resolve } = Promise.withResolvers<object>()
      ws.addEventListener("close", ({ code, reason }) =>
        resolve({ code, reason }),
      )
      ws.accept()
      expect(await promise).toEqual(malformed)
      ana.type("continue")
      await ana.saved()
      expect((await info(name)).connections).toBe(1)
    },
  )

  test("with a vector too large to read, gets the whole page", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    const bia = await DocPeer.join(name, "user:bia")
    const answers = answersTo(bia)
    const vector = new Uint8Array(1_000_001).fill(255)
    bia.send(packOpen({ n: 2, editor: 0, vector }))
    const { n, data } = await until(() => answers[0], "answered")
    const whole = new Y.Doc()
    Y.applyUpdate(whole, data)
    expect([n, textOf(whole), bia.closed]).toEqual([2, "hi", null])
  })

  test("and keeps asking for the whole page pays for it and leaves, even after the room sleeps", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "x".repeat(200_000))
    await ana.saved()
    const bia = await DocPeer.join(name, "user:bia")
    const answers = answersTo(bia)
    await evictDurableObject(stubOf(name))
    // A balance of 400 thousand bytes: the second page already leaves it in the red.
    const meter = new Meter({ messages: 100, bytes: 5_000 })
    await tweak(name, { meter })
    for (const n of [2, 3, 4])
      bia.send(packOpen({ n, editor: 0, vector: new Uint8Array([0]) }))
    expect(await bia.out()).toEqual({
      code: Close.limited,
      reason: "too many bytes",
    })
    expect(answers.map((a) => a.n)).toEqual([2, 3])
    expect(ana.closed).toBeNull()
  })
})

describe("two people on the same page", () => {
  test("end with the same text, and each character has an author", async () => {
    const name = wiki()
    const [ana, bia] = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:bia"),
    ]
    ana.type("aaaaaaaaaa")
    bia.type("bbbbbbbbbb")
    await Promise.all([ana.saved(), bia.saved()])
    await until(() => ana.text === bia.text && ana.text.length === 20, "equal")
    const text = await roomText(name)
    expect(text).toBe(ana.text)
    await delivered(name)
    expect(authors(api.log(name))).toEqual({
      "user:ana": "a".repeat(10),
      "user:bia": "b".repeat(10),
    })
    expect(textOf(replay(api.log(name)))).toBe(text)
  })

  test("who type the first character together write in the same block", async () => {
    const name = wiki()
    const [ana, bia] = await Promise.all([
      DocPeer.join(name),
      DocPeer.join(name, "user:bia"),
    ])
    ana.type("a")
    bia.type("b")
    await until(() => ana.text === bia.text && ana.text.length === 2, "equal")
    expect(ana.doc.getXmlFragment(FIELD).length).toBe(1)
    expect(await roomText(name)).toHaveLength(2)
  })

  test("see the edit once, and the author only gets the confirmation", async () => {
    const name = wiki()
    const [ana, bia] = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:bia"),
    ]
    const before = ana.order.length
    ana.type("hi")
    await bia.shows("hi")
    await ana.saved()
    expect(ana.order.slice(before)).toEqual([])
    expect(bia.order.filter((t) => t === "edit")).toHaveLength(2)
    expect(ana.savedUpTo).toBe(3)
  })
})

describe("an edit", () => {
  test("that is new saves the clientID in the first entry, and whoever reconnects leaves none", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("abc")
    await ana.saved()
    const rows = await rowsOf(name)
    ana.leave()
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    expect(await rowsOf(name)).toBe(rows)
    await delivered(name)
    const mine = updates(name).filter((e) => e.actor === "user:ana")
    const [first, ...others] = mine.map((e) => e.binds)
    expect(first).toEqual([ana.doc.clientID])
    expect([...new Set(others)]).toEqual([null])
    back.type("d")
    await back.saved()
    await delivered(name)
    expect(updates(name).at(-1)?.binds).toEqual([back.doc.clientID])
  })

  test("with a gap makes the room ask for what is missing, once, and nothing is lost", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia")
    ana.held = []
    ana.type("abcd")
    const [, ...later] = ana.held
    ana.held = null
    ana.answersAsk = false
    for (const update of later) ana.push(update)
    await until(() => ana.asked === 2, "asked again")
    expect(bia.text).toBe("")
    expect(await roomText(name)).toBe("")
    ana.push(ana.state, "all")
    await bia.shows("abcd")
    await ana.saved()
    expect(ana.asked).toBe(2)
    expect(ana.refused).toBeUndefined()
    await delivered(name)
    expect(authors(api.log(name))).toEqual({ "user:ana": "abcd" })
  })

  test("made offline gets in whole when the person comes back, even in a rebuilt room", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("first")
    await ana.saved()
    ana.leave()
    ana.type(" far")
    const bia = await DocPeer.join(name, "user:bia")
    bia.type(" bia")
    await bia.saved()
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    await until(() => bia.text === back.text, "equal")
    for (const word of ["first", " far", " bia"])
      expect(bia.text).toContain(word)
  })
})

describe("a room that sleeps or crashes", () => {
  test("wakes with the text, the connections and those present", async () => {
    const name = wiki()
    const [ana, bia] = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:bia"),
    ]
    ana.type("first")
    ana.here({ cursor: 3 })
    await bia.shows("first")
    const { bootedAt } = await info(name)
    await until(() => Date.now() > bootedAt, "next millisecond")
    await evictDurableObject(stubOf(name))
    bia.type(" second")
    await ana.shows("first second")
    expect((await info(name)).bootedAt).toBeGreaterThan(bootedAt)
    const late = await DocPeer.join(name, "user:caio")
    expect(late.text).toBe("first second")
    expect(late.people.get(ana.me)?.state).toEqual({ cursor: 3 })
  })

  test("on a crash, comes back with what it saved, and the author brings the rest that someone already saw", async () => {
    const name = wiki()
    const [ana, bia] = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:bia"),
    ]
    await pace(name, NEVER)
    ana.type("what bia saw")
    await bia.shows("what bia saw")
    await abort(name)
    await ana.out()
    expect(await roomText(name)).toBe("w")
    const back = await DocPeer.join(name, "user:ana", { state: ana.state })
    expect(back.text).toBe("what bia saw")
    expect(await roomText(name)).toBe("what bia saw")
  })
})

describe("Yjs cleaning the format after an edit", () => {
  test("leaves a second entry, from the room, and the log alone rebuilds the page", async () => {
    const name = wiki()
    const [ana, bia] = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:bia"),
    ]
    ana.type("a paragraph in bold")
    await bia.shows("a paragraph in bold")
    bia.held = []
    ana.body.format(0, 19, { bold: true })
    bia.body.delete(0, 19)
    await ana.saved()
    bia.release()
    await bia.saved()
    await delivered(name)
    const rows = updates(name)
    expect(rows.at(-1)?.actor).toBe("system:realtime")
    expect(rows.at(-2)?.actor).toBe("user:bia")
    const same = Y.encodeStateAsUpdate(await docOf(name))
    expect(Y.encodeStateAsUpdate(replay(rows))).toEqual(same)
    await until(() => Y.encodeStateAsUpdate(ana.doc).length === same.length)
    expect(Y.encodeStateAsUpdate(ana.doc)).toEqual(same)
    expect(Y.encodeStateAsUpdate(bia.doc)).toEqual(same)
  })
})

describe("a read-only person", () => {
  const reader = { claims: { level: "read" as const } }

  test("leaves if they write, by an edit or by what they claim to have from offline", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    for (const t of ["edit", "all"] as const) {
      const leo = await DocPeer.join(name, "user:leo", reader)
      leo.push(editOn(leo.doc, append("invasion")), t)
      expect(await leo.out()).toMatchObject({ code: Close.forbidden })
      expect(leo.savedUpTo).toBe(0)
    }
    ana.type("ok")
    await ana.saved()
    expect(await roomText(name)).toBe("ok")
  })

  test("shows up with their cursor, without leaving an entry", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const { seq } = await info(name)
    const leo = await DocPeer.join(name, "user:leo", reader)
    leo.here({ cursor: 1 })
    await until(() => ana.people.get(leo.me)?.state, "cursor")
    expect((await info(name)).seq).toBe(seq)
  })
})
