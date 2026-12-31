import { evictDurableObject } from "cloudflare:test"
import { ANSWER_MS, Close, DOC, fromBase64 } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  agentWrites,
  alarmIn,
  cool,
  DocPeer,
  delivered,
  FIELD,
  hear,
  limits,
  onSnapshot,
  roomText,
  snapshotIn,
  textOf,
  Y,
} from "./doc-peer.ts"
import {
  type FakeApi,
  info,
  internal,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"
import { longRings } from "./long-timers.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const SOON = { compactMs: 0 }
const refuse = (status: number) => new Response("", { status })

const caughtUp = (name: string) =>
  until(async () => {
    const { seq, pending } = await info(name)
    return pending === 0 && (await snapshotIn(name)).sent === seq
  }, "snapshot sent")

function textIn(data: string): string {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, fromBase64(data))
  return textOf(doc)
}

/** A person on a page with this text, already saved, and the snapshot of it going out soon. */
async function writer(name: string, text = "hi", change: object = SOON) {
  const ana = await DocPeer.join(name)
  ana.type(text)
  await ana.saved()
  await limits(name, change)
  return ana
}

/** A slow machine gets to the next try, but never before its wait: 1 s, 2 s, 4 s. */
function expectWaits(times: number[]) {
  for (const [i, at] of times.slice(1).entries())
    expect(at - (times[i] ?? 0)).toBeGreaterThan(900 * 2 ** i)
}

describe("the snapshot", () => {
  test("takes to the API the page, the plain text and the editor version", async () => {
    const name = wiki()
    await internal(name, "editor", { editor: 4 })
    const calls = onSnapshot(api, name)
    await limits(name, SOON)
    expect((await agentWrites(name, "hi", { editor: 4 })).status).toBe(200)
    await caughtUp(name)
    const last = calls.at(-1)
    expect(last).toMatchObject({
      room: name,
      upto: (await info(name)).seq,
      editor: 4,
      text: { [FIELD]: "hi" },
      version: false,
    })
    expect(textIn(last?.data ?? "")).toBe("hi")
  })

  test("waits for the oldest entry to be a minute old", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    const ana = await writer(name, "hi", {})
    await until(async () => (await info(name)).pending === 0, "delivered")
    await wait(150)
    expect(calls).toEqual([])
    expect((await snapshotIn(name)).upto).toBe(0)
    const due = await alarmIn(name)
    expect(due).toBeGreaterThan(50_000)
    expect(due).toBeLessThanOrEqual(60_000)
    expect(ana.closed).toBeNull()
  })

  test("does not wait when the edits are few and large", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    const ana = await writer(name, "", {})
    for (const letter of "ab") {
      ana.body.insert(0, letter.repeat(600_000))
      await ana.saved()
    }
    await until(() => calls.length, "snapshot", 10_000)
    expect(calls[0]?.text[FIELD]).toHaveLength(1_200_000)
    expect(ana.closed).toBeNull()
  })

  test("goes out with people writing nonstop, one at a time", async () => {
    const name = wiki()
    let [open, most] = [0, 0]
    const calls = onSnapshot(api, name, async () => {
      most = Math.max(most, ++open)
      await wait(50)
      open--
    })
    const compactMs = 300
    const began = Date.now()
    const ana = await writer(name, "hi", { compactMs })
    for (let i = 0; i < 50; i++) {
      ana.type("a")
      await wait(20)
    }
    await until(() => calls.length >= 2, "two snapshots")
    // On a slow machine more of them fit: the comparison is per interval.
    expect(calls.length * compactMs).toBeLessThanOrEqual(Date.now() - began)
    expect(most).toBe(1)
    const uptos = calls.map((c) => c.upto)
    expect(uptos).toEqual([...new Set(uptos)].sort((a, b) => a - b))
  })

  test("is only one for a burst of edits", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    expect(await roomText(name)).toBe("")
    for (let i = 0; i < 20; i++) await agentWrites(name, "x")
    expect(calls).toEqual([])
    await limits(name, SOON)
    await caughtUp(name)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.text[FIELD]?.match(/x/g)).toHaveLength(20)
  })

  test("does not go out again because someone entered only to look", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    const ana = await writer(name)
    await caughtUp(name)
    const { length } = calls
    ana.leave()
    const bia = await DocPeer.join(name, "user:bia")
    bia.here({ cursor: 1 })
    bia.leave()
    await wait(200)
    expect(calls).toHaveLength(length)
  })

  test("only goes after the API has every entry that it covers", async () => {
    const name = wiki()
    const seen: [upto: number, rows: number][] = []
    const calls = onSnapshot(api, name, ({ upto }) => {
      seen.push([upto, api.log(name).length])
    })
    api.sync = "down"
    await writer(name, "hi", { ...SOON, quietMs: 0 })
    await until(async () => (await snapshotIn(name)).upto === 4, "local")
    await wait(100)
    expect(calls).toEqual([])
    api.sync = "ok"
    await until(() => calls.length, "snapshot", 10_000)
    for (const [upto, rows] of seen) expect(rows).toBeGreaterThanOrEqual(upto)
  })
})

describe("a room that wakes", () => {
  test("reads the snapshot and only the entries after it", async () => {
    const name = wiki()
    const ana = await writer(name, "first")
    await caughtUp(name)
    await limits(name, {})
    ana.type(" second")
    await ana.saved()
    await evictDurableObject(stubOf(name))
    expect(await roomText(name)).toBe("first second")
    const { upto, sent } = await snapshotIn(name)
    expect(upto).toBeGreaterThan(0)
    expect(sent).toBe(upto)
    expect(upto).toBeLessThan((await info(name)).seq)
    ana.type("!")
    await ana.saved()
    ana.leave()
    await cool(name)
    const bia = await DocPeer.join(name, "user:bia")
    expect(bia.text).toBe("first second!")
  })

  test("has nothing scheduled when the page is idle", async () => {
    const rang = longRings()
    const name = wiki()
    const ana = await writer(name, "hi", { ...SOON, quietMs: 0 })
    await caughtUp(name)
    await until(async () => (await alarmIn(name)) > 50_000, "resting")
    rang.length = 0
    const began = Date.now()
    await evictDurableObject(stubOf(name))
    // It waits for whatever keeps the room awake, and a delivery would for `ANSWER_MS`.
    expect(Date.now() - began).toBeLessThan(ANSWER_MS / 2)
    expect(rang).toEqual([])
    expect(ana.closed).toBeNull()
    ana.leave()
    const DAY = 86_400_000
    await until(async () => (await alarmIn(name)) > 6.9 * DAY, "idle")
  })
})

describe("a snapshot that the API does not accept", () => {
  test("comes back after a wait of its own, without counting as a failed delivery", async () => {
    const name = wiki()
    const warned = hear("warn")
    const calls = onSnapshot(api, name, (_, count) =>
      count === 1 ? refuse(503) : undefined,
    )
    await writer(name)
    await until(() => calls.length, "refused")
    expect((await info(name)).attempts).toBe(0)
    await until(() => calls.length > 1, "second try")
    await caughtUp(name)
    expect(warned(name, "snapshot-retry")).toEqual([
      expect.objectContaining({ reason: "status 503", attempts: 1 }),
    ])
  })

  test("is not insisted on at each delivery, not even after the room sleeps", async () => {
    const name = wiki()
    const times: number[] = []
    onSnapshot(api, name, () => {
      times.push(Date.now())
      return refuse(413)
    })
    const ana = await writer(name)
    await until(() => times.length, "refused")
    for (let i = 0; i < 10; i++) {
      ana.typeInRows("y")
      await wait(50)
      if (i !== 5) continue
      await evictDurableObject(stubOf(name))
      await limits(name, SOON)
    }
    await until(async () => (await info(name)).pending === 0, "delivered")
    expect(api.log(name)).toHaveLength(14)
    expectWaits(times)
  })

  test("does not stop the room from going cold and coming back from the entries", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name, () => refuse(413))
    const ana = await writer(name)
    await until(() => calls.length, "refused")
    ana.leave()
    await cool(name)
    const bia = await DocPeer.join(name, "user:bia")
    expect(bia.text).toBe("hi")
  })

  test("with an answer that is not in the contract waits too", async () => {
    const name = wiki()
    const times: number[] = []
    onSnapshot(api, name, () => {
      times.push(Date.now())
      return Response.json({ ok: true })
    })
    await writer(name)
    await until(() => times.length, "answered")
    await wait(200)
    expectWaits(times)
    expect((await snapshotIn(name)).sent).toBe(0)
  })
})

describe("a deleted page", () => {
  const erase = (name: string) => internal(name, "erase", { at: Date.now() })

  test("in the API leaves the room when the snapshot gets there, and whoever saw it stays in the room", async () => {
    const name = wiki()
    onSnapshot(api, name, () =>
      Response.json({ outcome: "gone", at: Date.now() }),
    )
    const ana = await writer(name)
    await until(() => ana.json.some((f) => f.t === "shut"), "shut")
    expect(ana.json.find((f) => f.t === "shut")).toEqual({
      ...{ t: "shut", block: DOC, code: "not_found" },
    })
    expect(ana.closed).toBeNull()
    expect(await info(name)).toMatchObject({
      ...{ loaded: false, seq: 0, connections: 1 },
    })
  })

  test("along with the whole room takes everyone out of it", async () => {
    const name = wiki()
    onSnapshot(api, name, () =>
      Response.json({ outcome: "gone", at: Date.now(), room: true }),
    )
    const ana = await writer(name)
    expect(await ana.out()).toMatchObject({ code: Close.kicked })
    expect(await info(name)).toMatchObject({
      ...{ loaded: false, seq: 0, connections: 0 },
    })
  })

  test("with a snapshot in flight does not come back through it", async () => {
    const name = wiki()
    const { promise, resolve } = Promise.withResolvers<void>()
    const calls = onSnapshot(api, name, () => promise)
    await writer(name, "secret")
    await until(() => calls.length, "in flight")
    expect((await erase(name)).status).toBe(200)
    api.fill(name, DOC, [])
    // A ticket from the same millisecond is still one of those that the deleted room kicked.
    await wait(2)
    const bia = await DocPeer.join(name, "user:bia")
    expect(bia.text).toBe("")
    resolve()
    await wait(100)
    api.snapshots.delete(name)
    expect(await snapshotIn(name)).toEqual({ upto: 0, sent: 0 })
    bia.type("new")
    await bia.saved()
    expect(await roomText(name)).toBe("new")
    await delivered(name)
    expect(api.log(name).length).toBeGreaterThan(2)
    expect(await info(name)).toMatchObject({ stopped: null })
  })

  test("in the middle of an edit stays deleted", async () => {
    const name = wiki()
    const ana = await writer(name)
    const writing = agentWrites(name, "late", { iat: Date.now() - 1_000 })
    // The API deletes what it has before telling the room, and takes nothing more from it.
    api.sync = "down"
    api.fill(name, DOC, [])
    api.snapshots.delete(name)
    await erase(name)
    expect([200, 403, 409]).toContain((await writing).status)
    await ana.out()
    expect(await roomText(name)).not.toContain("hi")
  })
})

test("an edit that arrives with the snapshot in flight goes in the next one", async () => {
  const name = wiki()
  const { promise, resolve } = Promise.withResolvers<void>()
  const calls = onSnapshot(api, name, (_, count) =>
    count === 1 ? promise : undefined,
  )
  const ana = await writer(name, "one")
  await until(() => calls.length, "in flight")
  ana.type(" two")
  await ana.saved()
  resolve()
  await caughtUp(name)
  expect(calls[0]?.text[FIELD]).toBe("one")
  expect(api.snapshots.get(name)?.text).toEqual({ [FIELD]: "one two" })
})
