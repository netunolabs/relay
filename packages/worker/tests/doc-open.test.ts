import { evictDurableObject } from "cloudflare:test"
import { DOC, packOpen, readDoc } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Page } from "../src/doc/page.ts"
import { Meter } from "../src/room/meter.ts"
import {
  append,
  DocPeer,
  editOn,
  hear,
  limits,
  roomText,
  rowsOf,
  snapshotIn,
  stateOf,
  textOf,
  within,
  Y,
} from "./doc-peer.ts"
import {
  type FakeApi,
  info,
  mockApi,
  stubOf,
  tweak,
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

const NONE = new Uint8Array([0])

/** The tab opens the doc again, on the same connection, with a document that has nothing. */
const reopen = (peer: DocPeer, n: number) =>
  peer.send(packOpen({ n, editor: 0, vector: NONE }))

/** The number and the text of each `all` that is still to reach this tab. */
function answersTo({ ws }: DocPeer) {
  const answers: { n: number; text: string }[] = []
  ws.addEventListener("message", ({ data }) => {
    if (typeof data === "string") return
    const message = readDoc(new Uint8Array(data))
    if (message?.t !== "all") return
    const doc = new Y.Doc()
    Y.applyUpdate(doc, message.data)
    answers.push({ n: message.n, text: textOf(doc) })
  })
  return answers
}

describe("opening the doc again on the same connection", () => {
  test("starts everything over, with the new number, even without having answered the previous request", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    const bia = await DocPeer.open(name, "user:bia")
    bia.answersAsk = false
    await until(() => bia.asked === 1, "asked")
    const answers = answersTo(bia)
    const before = bia.order.length
    reopen(bia, 7)
    await until(() => bia.asked === 2, "asked again")
    expect(bia.order.slice(before)).toEqual(["doc", "all", "ask"])
    expect(answers).toEqual([{ n: 7, text: "hi" }])
    expect((await info(name)).members).toBe(2)
    ana.type("!")
    await bia.shows("hi!")
  })

  test("resets the refusal, and brings what the room ignored because of it", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    ana.push(editOn(ana.doc, append("invasion"), ana.page?.gen))
    await ana.refusal()
    const rows = await rowsOf(name)
    ana.type("ignored")
    ana.here({ cursor: 1 })
    await until(() => leo.people.get(ana.me)?.state, "heard")
    expect(await rowsOf(name)).toBe(rows)
    reopen(ana, 2)
    await leo.shows("ignored")
    ana.type("!")
    await leo.shows("ignored!")
    await ana.saved()
    expect(ana.closed).toBeNull()
  })

  test("is charged by the size of the doc, and only the first time is free", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.body.insert(0, "x".repeat(50_000))
    await ana.saved()
    const spy = vi.spyOn(Meter.prototype, "owe")
    const owed = () =>
      spy.mock.calls
        .filter(([person]) => person === "user:bia")
        .reduce((sum, [, bytes]) => sum + bytes, 0)
    const bia = await DocPeer.join(name, "user:bia")
    expect(owed()).toBeLessThan(10_000)
    const free = owed()
    reopen(bia, 2)
    await until(() => bia.asked === 2, "opened again")
    await until(() => owed() - free > 50_000, "charged")
    expect(owed() - free).toBeLessThan(60_000)
  })

  test("after closing it brings what was written in the meantime", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia")
    bia.send(JSON.stringify({ t: "close", block: DOC }))
    await until(async () => (await info(name)).members === 1, "closed")
    const before = bia.order.length
    const rows = await rowsOf(name)
    bia.type("alone")
    ana.type("hi")
    await ana.saved()
    await wait(100)
    expect(bia.order).toHaveLength(before)
    expect(await rowsOf(name)).toBe(rows + 2)
    reopen(bia, 2)
    await until(() => ana.text === bia.text, "equal")
    expect(ana.text).toHaveLength("alonehi".length)
    expect([bia.refused, bia.closed]).toEqual([undefined, null])
  })
})

describe("the document in memory", () => {
  const loaded = (name: string) =>
    within(name, (o) => {
      const { loadedPage } = o as unknown as { loadedPage: Page | null }
      return loadedPage !== null
    })
  const sweep = (name: string) => within(name, (o) => o.sweep())
  /** A second after the last one leaves, the room would sweep on its own, between two looks. */
  const holdSweeps = (name: string) => tweak(name, { sweep: () => {} })

  /** The snapshot and the version have gone out, and nothing else waits. */
  const settled = async (name: string) => {
    await limits(name, { compactMs: 0, quietMs: 0 })
    await until(async () => {
      const { seq, pending } = await info(name)
      return pending === 0 && (await snapshotIn(name)).sent === seq
    }, "settled")
    await until(
      () =>
        within(name, (o) => {
          const { choreAt } = o as unknown as { choreAt(): number | null }
          return choreAt.call(o) === null
        }),
      "nothing left",
    )
  }

  test("stays with someone in the doc, goes away in the sweep after the last one, and comes back the same", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("text")
    ana.body.format(0, 2, { bold: true })
    await ana.saved()
    await settled(name)
    await sweep(name)
    expect(await loaded(name)).toBe(true)
    const before = await stateOf(name)
    await holdSweeps(name)
    ana.leave()
    await until(async () => (await info(name)).members === 0, "alone")
    expect(await loaded(name)).toBe(true)
    await sweep(name)
    expect(await loaded(name)).toBe(false)
    expect(await stateOf(name)).toEqual(before)
    expect(await loaded(name)).toBe(true)
    await sweep(name)
    const bia = await DocPeer.join(name, "user:bia", { state: ana.state })
    expect(bia.text).toBe(ana.text)
    bia.type("!")
    await bia.saved()
    expect(await roomText(name)).toBe("text!")
    expect([bia.restarts, bia.refused]).toEqual([0, undefined])
  })

  test("stays while a snapshot of it is still to be saved", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("text")
    await ana.saved()
    ana.leave()
    await until(async () => (await info(name)).members === 0, "alone")
    await until(async () => (await info(name)).pending === 0, "delivered")
    await sweep(name)
    expect(await loaded(name)).toBe(true)
  })

  test("goes away even with the API refusing the snapshot, which is already on the room's disk", async () => {
    const name = wiki()
    api.on.set("snapshot", () => new Response("", { status: 413 }))
    const ana = await DocPeer.join(name)
    ana.type("text")
    await ana.saved()
    await limits(name, { compactMs: 0 })
    ana.leave()
    await until(async () => {
      const { seq, pending, members } = await info(name)
      const { upto } = await snapshotIn(name)
      return !members && !pending && upto === seq
    }, "alone")
    await sweep(name)
    expect((await snapshotIn(name)).sent).toBe(0)
    expect(await loaded(name)).toBe(false)
    expect(await roomText(name)).toBe("text")
  })

  test("goes away without forgetting that the doc is full, and without warning again", async () => {
    const name = wiki()
    const errors = hear("error")
    const ana = await DocPeer.join(name)
    ana.type("a".repeat(500))
    await ana.saved()
    await limits(name, { stateBytes: 400, compactMs: 0, quietMs: 0 })
    ana.body.delete(0, 1)
    await until(() => ana.page?.blocked === "full", "blocked")
    ana.leave()
    await until(async () => (await info(name)).members === 0, "alone")
    await until(async () => {
      await sweep(name)
      return !(await loaded(name))
    }, "released")
    const bia = await DocPeer.join(name, "user:bia")
    expect(bia.pages.map((p) => p.blocked)).toEqual(["full"])
    expect(errors(name, "doc-blocked")).toHaveLength(1)
  })

  test("goes away also after a request from the API, with the room empty and asleep", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("text")
    await ana.saved()
    await settled(name)
    ana.leave()
    await until(async () => (await info(name)).members === 0, "alone")
    await evictDurableObject(stubOf(name))
    await holdSweeps(name)
    expect(await loaded(name)).toBe(false)
    expect(await roomText(name)).toBe("text")
    expect(await loaded(name)).toBe(true)
    await sweep(name)
    expect(await loaded(name)).toBe(false)
    expect(api.snapshots.get(name)?.text).toEqual({ body: "text" })
  })
})
