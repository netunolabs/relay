import { evictDurableObject } from "cloudflare:test"
import { packOpen, readDoc, sumOf } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Page } from "../src/doc/page.ts"
import {
  append,
  DocPeer,
  delivered,
  docOf,
  hear,
  limits,
  pageWith,
  pair,
  replay,
  roomText,
  rootsOf,
  snapshotIn,
  textOf,
  Y,
} from "./doc-peer.ts"
import { xmlOf } from "./doc-wild.ts"
import {
  abort,
  dial,
  type FakeApi,
  info,
  mockApi,
  stubOf,
  ticket,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
let errors: ReturnType<typeof hear>
beforeEach(() => {
  api = mockApi()
  errors = hear("error")
})
afterEach(() => {
  vi.restoreAllMocks()
})

const sumIn = (doc: Y.Doc) => sumOf(rootsOf(doc))

const sumsOf = (peer: DocPeer) =>
  peer.json.filter((f) => f.t === "sum").map((f) => f.sum)

const isStill = async (name: string) =>
  (await snapshotIn(name)).upto === (await info(name)).seq

/** The snapshot goes out now, and the next ones wait again. */
async function rest(name: string) {
  await limits(name, { compactMs: 0 })
  await until(() => isStill(name), "compacted")
  await limits(name, {})
}

/** A tab that started to show something nobody else has. */
const stray = ({ doc }: DocPeer) =>
  doc.transact(() => append("only me")(doc), "room")

describe("the sum of the page", () => {
  test("goes to everyone after the last edit that it counts", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    ana.type("hi")
    await ana.saved()
    await rest(name)
    await until(() => sumsOf(leo).length, "sum")
    const sum = sumIn(await docOf(name))
    expect(sumsOf(leo)).toEqual([sum])
    expect(sumsOf(ana)).toEqual([sum])
    expect(leo.order).toEqual(["init", "doc", "all", "edit", "edit", "sum"])
    expect([ana.restarts, leo.restarts]).toEqual([0, 0])
  })

  test("never speaks of what the tab has not received yet, with people writing nonstop", async () => {
    const name = wiki()
    const people = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:bia"),
    ]
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    await limits(name, { compactMs: 0 })
    const isEnough = () => sumsOf(leo).length > 5
    const end = Date.now() + 15_000
    for (let i = 0; i < 150 || (!isEnough() && Date.now() < end); i++) {
      people[i % 2]?.type("a")
      await wait(i < 150 ? 2 : 100)
    }
    await Promise.all(people.map((p) => p.saved()))
    await until(() => isStill(name), "compacted")
    expect(isEnough()).toBe(true)
    for (const peer of [leo, ...people]) {
      await peer.shows(await roomText(name))
      expect(peer.restarts).toBe(0)
    }
  })

  test("reaches someone who enters when nothing changed, after what they give back, also if the room slept", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    await rest(name)
    ana.leave()
    const heard = ["init", "doc", "all", "ask", "saved", "sum"]
    const bia = await DocPeer.join(name, "user:bia")
    await until(() => sumsOf(bia).length, "sum")
    expect(bia.heard).toEqual(heard)
    expect(sumsOf(bia)).toEqual([sumIn(bia.doc)])
    bia.leave()
    await evictDurableObject(stubOf(name))
    const caio = await DocPeer.join(name, "user:caio")
    await until(() => sumsOf(caio).length, "sum")
    expect(caio.heard).toEqual(heard)
    expect(sumsOf(caio)).toEqual(sumsOf(bia))
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    await until(() => sumsOf(leo).length, "sum")
    expect(leo.heard).toEqual(["init", "doc", "all", "sum"])
  })

  test("does not go to someone who enters with edits after the snapshot", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    await rest(name)
    ana.type("!")
    await ana.saved()
    const bia = await DocPeer.join(name, "user:bia")
    await bia.shows("hi!")
    expect(sumsOf(bia)).toEqual([])
  })

  test("does not go to someone in the room who has not opened the doc, and neither do the edits", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await dial(name, await ticket(name, "user:bia"))
    const heard: string[] = []
    bia.binaryType = "arraybuffer"
    bia.addEventListener("message", ({ data }) => {
      const frame =
        typeof data === "string"
          ? (JSON.parse(data) as { t: string })
          : readDoc(new Uint8Array(data as ArrayBuffer))
      if (frame && frame.t !== "people") heard.push(frame.t)
    })
    bia.accept()
    ana.type("hi")
    await ana.saved()
    await rest(name)
    await until(() => sumsOf(ana).length, "sum")
    await wait(100)
    expect(heard).toEqual(["init"])
    bia.send(packOpen({ n: 1, editor: 0, vector: new Uint8Array([0]) }))
    await until(() => heard.length === 4, "opened")
    expect(heard).toEqual(["init", "doc", "all", "ask"])
  })

  test("waits for whoever still owes an `all`, and not for whoever lost the right to write before it", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.answersAsk = false
    ana.type("c")
    await bia.shows("abc")
    const { asked } = ana
    await evictDurableObject(stubOf(name))
    bia.save()
    await until(() => ana.asked > asked, "asked")
    const [before, heard] = [sumsOf(ana).length, sumsOf(bia).length]
    bia.body.insert(0, "!")
    await bia.saved()
    await rest(name)
    await until(() => sumsOf(bia).length > heard, "sum")
    expect(sumsOf(ana)).toHaveLength(before)
    const caio = await DocPeer.join(name, "user:caio", { editor: 9 })
    caio.type("?")
    await until(() => ana.page?.write === false, "read only")
    await rest(name)
    await until(() => sumsOf(ana).length > before, "sum")
  })

  test("is missing on a page that came from the API, until the next snapshot", async () => {
    const name = wiki()
    const data = Buffer.from(Y.encodeStateAsUpdate(pageWith("first")))
    api.on.set("state", () =>
      Response.json({
        last: 1,
        snapshot: { upto: 1, data: data.toString("base64"), editor: 0 },
        entries: [],
        clients: [[7, "system:realtime"]],
      }),
    )
    const ana = await DocPeer.join(name)
    expect(ana.order).toEqual(["init", "doc", "all", "ask"])
    ana.type("!")
    await ana.saved()
    await rest(name)
    await until(() => sumsOf(ana).length, "sum")
    expect(sumsOf(ana)).toEqual([sumIn(ana.doc)])
  })
})

describe("a tab that shows another page", () => {
  test("starts over from the room once, and writes again", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia")
    stray(bia)
    expect(bia.text).toBe("\nonly me")
    ana.type("hi")
    await ana.saved()
    await rest(name)
    await bia.shows("hi")
    bia.type("!")
    await ana.shows("hi!")
    await rest(name)
    expect([ana.restarts, bia.restarts]).toEqual([0, 1])
    expect([bia.refused, bia.closed]).toEqual([undefined, null])
  })

  test("and does not start over stays as it was, without getting in the way of the others", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia", { stubborn: true })
    stray(bia)
    ana.type("hi")
    await ana.saved()
    await rest(name)
    await until(() => sumsOf(bia).length, "sum")
    expect(bia.text).toBe("hi\nonly me")
    expect(await roomText(name)).toBe("hi")
    expect(ana.text).toBe("hi")
  })
})

describe("the characters that the room lost, and whose author does not come back", () => {
  test("leave the screen of the others, even if nobody writes anything more", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    await rest(name)
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    const others = [bia, leo]
    ana.answersAsk = false
    ana.type("cde")
    for (const peer of others) await peer.shows("abcde")
    await evictDurableObject(stubOf(name))
    ana.leave()
    for (const peer of others) await peer.shows("ab")
    expect(await roomText(name)).toBe("ab")
    expect(others.map((p) => p.restarts)).toEqual([1, 1])
    expect(others.map((p) => p.closed)).toEqual([null, null])
  })

  test("also leave the screen of whoever had deleted one of them, when the wait is over", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("cde")
    await bia.shows("abcde")
    bia.held = []
    bia.body.delete(3, 1)
    await abort(name)
    await Promise.all([ana.out(), bia.out()])
    const back = await bia.back()
    await until(() => back.asked > 0, "asked")
    await rest(name)
    await until(() => sumsOf(back).length, "sum")
    // They may still come back, and until then what she deleted is not saved.
    expect([back.text, back.isSaved]).toEqual(["abce", false])
    await limits(name, { lostMs: 0 })
    await back.shows("ab")
    expect([back.restarts, await roomText(name)]).toEqual([1, "ab"])
  })
})

describe("a snapshot that does not open", () => {
  test("is not kept: the page goes on, reaches the API, and the snapshot goes out when it can", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia")
    const tries: number[] = []
    // The old document has already left memory when it fails.
    const broken = vi
      .spyOn(Page.prototype, "reopen")
      .mockImplementation(function (this: Page) {
        tries.push(Date.now())
        this.doc = new Y.Doc()
        throw new Error("does not open")
      })
    const compactMs = 1_000
    await limits(name, { compactMs })
    ana.type("hi")
    const failures = () => errors(name, "reopen-failed").length
    await until(() => failures() > 0, "failed")
    ana.type("!")
    await bia.shows("hi!")
    await delivered(name)
    expect(textOf(replay(api.log(name)))).toBe("hi!")
    expect((await snapshotIn(name)).upto).toBe(0)
    await wait(300)
    // A slow machine gets to the next try, but never before its wait.
    for (const [i, at] of tries.slice(1).entries())
      expect(at - (tries[i] ?? 0)).toBeGreaterThanOrEqual(compactMs)
    expect(failures()).toBe(tries.length)
    expect(sumsOf(bia)).toEqual([])
    broken.mockRestore()
    await until(() => isStill(name), "compacted")
    await until(() => sumsOf(bia).length, "sum")
    expect([bia.text, bia.restarts, bia.closed]).toEqual(["hi!", 0, null])
  })

  test("and if only the sum fails, it is kept without it", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const broken = vi.spyOn(Page.prototype, "sum").mockImplementation(() => {
      throw new Error("does not add up")
    })
    ana.type("hi")
    await ana.saved()
    await rest(name)
    expect(errors(name, "sum-failed")).toHaveLength(1)
    broken.mockRestore()
    const bia = await DocPeer.join(name, "user:bia")
    expect(bia.text).toBe("hi")
    expect([...sumsOf(ana), ...sumsOf(bia)]).toEqual([])
    await evictDurableObject(stubOf(name))
    expect(xmlOf(await docOf(name))).toBe(xmlOf(ana.doc))
  })
})
