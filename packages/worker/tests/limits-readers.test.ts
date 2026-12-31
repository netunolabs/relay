import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test"
import { Close, conversationBlock, MARK } from "@netunolabs/relay-contract"
import type { Claims } from "@netunolabs/relay-contract/ticket"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Badge } from "../src/room/door.ts"
import { Flow } from "../src/room/flow.ts"
import {
  CHAT,
  dial,
  expire,
  info,
  inside,
  kick,
  limit,
  mockApi,
  Peer,
  refusal,
  room,
  sayAs,
  stubOf,
  textPartsOf,
  ticket,
  tweak,
  until,
  wiki,
} from "./harness.ts"
import { RawTab, saved } from "./raw-tab.ts"

beforeEach(() => {
  mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const NOT_READING = { code: Close.limited, reason: "not reading" }
const READER: Partial<Claims> = { level: "read" }

interface Inner {
  ctx: DurableObjectState
  flow: Pick<Flow, "owed" | "toAll" | "mark"> & {
    lines: Map<string, { marks: Map<string, { at: number }> }>
  }
  strays: Map<string, { count: number; since: number }>
  broadcast(frame: string): void
  checkReaders(): void
  remember(ws: WebSocket, who: Badge): void
}

const reach = <T>(name: string, work: (o: Inner) => T): Promise<T> =>
  runInDurableObject(stubOf(name), (o: DurableObject) =>
    work(o as unknown as Inner),
  ) as Promise<T>

const linked = (name: string) =>
  inside(name, (_, state) => state.getWebSockets().length)

// A client that receives the close and does not answer: the room keeps receiving what it sends.
async function deaf(name: string, claims: Partial<Claims> = {}) {
  const token = await ticket(name, "user:mal", claims)
  const ws = await dial(name, token, undefined, `?conversation=${CHAT}`)
  const { promise: out, resolve } = Promise.withResolvers<object>()
  ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason }))
  ws.accept({ allowHalfOpen: true })
  return { ws, out }
}

/** Sends, after it is closed, more than the room accepts. */
async function flood(name: string, ws: WebSocket) {
  for (let i = 0; i < 1_100; i++) ws.send("x")
  await until(
    () => reach(name, ({ strays }) => strays.get("user:mal")?.count === 1_100),
    "ignored",
    10_000,
  )
}

/**
 * Lets the minute between two restarts pass, and waits for the next message to cut the connection.
 */
async function restarted(name: string, ws: WebSocket) {
  const { bootedAt: before } = await info(name)
  await tweak(name, { bootedAt: Date.now() - 60_001 })
  const bootedAt = () => info(name).then((i) => i.bootedAt)
  await until(
    async () => {
      if (ws.readyState !== WebSocket.CLOSED) ws.send("x")
      return (await bootedAt().catch(() => 0)) > before
    },
    "the room restarts",
    10_000,
  )
}

// A reader returns the mark, but the trip back takes time: with the test's small limits, two late
// ones would look like not reading.
const caughtUp = (name: string, readers: Peer[]) =>
  until(
    () =>
      reach(name, ({ flow }) =>
        readers.every((p) => p.closed || flow.owed(p.me) === 0),
      ),
    "caught up",
  )

/** Sends everyone more than the limit, one step at a time. */
async function pour(name: string, readers: Peer[]) {
  const frame = JSON.stringify({ t: "pad", pad: "x".repeat(Flow.STEP) })
  for (let i = 0; i < 8; i++) {
    await reach(name, (o) => o.broadcast(frame))
    await caughtUp(name, readers)
  }
}

describe("someone who does not read what they receive", () => {
  test("does not take out or lock the same person's computer, which reads", async () => {
    const name = room()
    const phone = await Peer.open(name, "user:ana")
    const computer = await Peer.open(name, "user:ana")
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 0 })
    phone.answersMarks = false
    // The last mark goes over the limit, and the check only comes with more than this.
    const frame = JSON.stringify({ t: "pad", pad: "x".repeat(1.1 * Flow.STEP) })
    for (let i = 0; i < 4; i++) {
      await reach(name, (o) => o.broadcast(frame))
      await caughtUp(name, [computer])
    }
    expect(phone.closed).toBeNull()
    const other = await ticket(name, "user:ana")
    computer.send({ t: "open", block: conversationBlock("other") })
    const isOpen = () => computer.frames.some((f) => f.conversation === "other")
    await until(() => computer.closed || isOpen(), "the other one")
    expect(computer.closed).toBeNull()
    expect(await phone.out()).toEqual(NOT_READING)
    expect(await refusal(name, other)).toBeNull()
  })

  test("nor does the door lock: only the late one leaves", async () => {
    const name = room()
    const phone = await Peer.open(name, "user:ana")
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 0 })
    phone.answersMarks = false
    const frame = JSON.stringify({ t: "pad", pad: "x".repeat(1.1 * Flow.STEP) })
    for (let i = 0; i < 4; i++) await reach(name, (o) => o.broadcast(frame))
    expect(phone.closed).toBeNull()
    expect(await refusal(name, await ticket(name, "user:ana"))).toBeNull()
    expect(await phone.out()).toEqual(NOT_READING)
  })

  test("leaves when they owe too much, and whoever reads stays, even when it is the same person", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 0 })
    const stuck = await Peer.open(name, "user:mal", READER)
    const reads = await Peer.open(name, "user:mal", READER)
    stuck.answersMarks = false
    for (let i = 0; !stuck.closed && i < 20; i++) {
      for (let j = 0; j < 40; j++) ana.say(`${i} ${j} `.padEnd(3_900, "x"))
      await ana.heard(`${i} 39 `.padEnd(3_900, "x"))
      await caughtUp(name, [ana, reads])
    }
    expect(await stuck.out()).toEqual(NOT_READING)
    ana.say("end")
    await reads.heard("end")
    expect([ana.closed, reads.closed]).toEqual([null, null])
    expect(reads.marks).toBeGreaterThan(1)
  })

  test("gets no help from returning the mark of another connection", async () => {
    const name = room()
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 0 })
    const stuck = await Peer.open(name, "user:mal", READER)
    const reads = await Peer.open(name, "user:eva", READER)
    stuck.answersMarks = false
    let helped = 0
    reads.ws.addEventListener("message", ({ data }) => {
      if (!String(data).startsWith(MARK) || stuck.closed) return
      stuck.ws.send(data as string)
      helped++
    })
    await pour(name, [reads])
    expect(await stuck.out()).toEqual(NOT_READING)
    expect(helped).toBeGreaterThan(2)
    expect(reads.closed).toBeNull()
  })

  test("a phone without a network does not lock the computer, but three times the limit does", async () => {
    const name = room()
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 0 })
    const computer = await Peer.open(name, "user:mal", READER)
    const open = [computer]
    for (let i = 0; i < 4; i++) {
      const lost = await deaf(name)
      await pour(name, open)
      expect(await lost.out).toEqual(NOT_READING)
      if (i === 1) open.push(await Peer.open(name, "user:mal"))
      expect(open.filter((p) => p.closed)).toEqual([])
    }
    expect(await refusal(name, await ticket(name, "user:mal"))).toEqual(
      NOT_READING,
    )
    expect(await refusal(name, await ticket(name, "user:bruno"))).toBeNull()
  })

  test("only the late connection leaves, and not the one that is one step behind", async () => {
    const name = room()
    // With 8.5 MB to receive, it is 22 s.
    const owing = (seconds: number) =>
      reach(name, (o) => {
        const at = Date.now() - seconds * 1_000
        const owes = (id: string, bytes: number) =>
          o.flow.lines.set(id, {
            ...{ own: 0, read: 0, asked: bytes },
            marks: new Map([["x", { upto: bytes, at }]]),
          })
        owes(late.me, 8_000_000)
        owes(near.me, 2 * Flow.STEP)
        o.checkReaders()
      })
    const [late, near] = [
      await Peer.open(name, "user:mal", READER),
      await Peer.open(name, "user:mal", READER),
    ]
    for (const peer of [late, near]) peer.answersMarks = false
    await owing(20)
    await until(() => late.marks, "asked")
    expect(late.closed).toBeNull()
    await owing(24)
    expect(await late.out()).toEqual(NOT_READING)
    await until(() => near.marks, "asked again")
    expect(near.closed).toBeNull()
  })

  test("the count of whoever left does not stay in the room's memory", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    bruno.ws.close(1000)
    await until(async () => (await info(name)).connections === 1, "left")
    const kept = () => reach(name, ({ flow }) => [...flow.lines.keys()])
    expect(await kept()).toContain(bruno.me)
    await reach(name, (o) => o.checkReaders())
    expect(await kept()).toEqual([ana.me])
  })

  test("a large message from a colleague does not close the tabs of someone who reads", async () => {
    const name = room()
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 0 })
    const tabs = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana"),
    ]
    const frame = JSON.stringify({ t: "pad", pad: "x".repeat(700_000) })
    await reach(name, (o) => o.broadcast(frame))
    await until(() => tabs.every((t) => t.marks > 0), "asked")
    await reach(name, (o) => o.broadcast('{"t":"end"}'))
    // The presence of whoever entered last goes out in its own time, and may come after.
    const hasRead = (tab: Peer) => tab.frames.some((f) => f.t === "end")
    await until(() => tabs.every(hasRead), "read")
    expect(tabs.map((t) => t.closed)).toEqual([null, null, null])
  })

  test("has time to read: several tabs that come back together do not drop", async () => {
    const api = mockApi()
    const name = wiki()
    for (const conversation of ["a", "b"])
      api.fill(name, conversationBlock(conversation), saved(50, 18_000))
    const tabs = await Promise.all(
      Array.from({ length: 5 }, () =>
        RawTab.enter(name, "user:ana", "conversation=a&conversation=b"),
      ),
    )
    const isIn = (tab: RawTab) => tab.closed || tab.opened.length === 2
    await until(() => tabs.every(isIn), "open", 15_000)
    await reach(name, (o) => o.checkReaders())
    for (const tab of tabs) await tab.settled()
    expect(tabs.map((tab) => tab.closed)).toEqual(Array(5).fill(null))
  })

  test("and leaves if the time passes and the mark does not come back", async () => {
    const name = room()
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 60_000 })
    const [stuck, reads] = [
      await Peer.open(name, "user:mal"),
      await Peer.open(name, "user:ana"),
    ]
    stuck.answersMarks = false
    await pour(name, [reads])
    const early = await reach(name, (o) => {
      o.checkReaders()
      return o.ctx.getWebSockets("user:mal").length
    })
    expect([early, stuck.closed]).toEqual([1, null])
    await reach(name, (o) => {
      for (const { marks } of o.flow.lines.values())
        for (const mark of marks.values()) mark.at -= 300_000
      o.checkReaders()
    })
    expect(await stuck.out()).toEqual(NOT_READING)
    expect(reads.closed).toBeNull()
  })

  test("the mark also covers what only one connection received", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const big = "x".repeat(3_900)
    for (let i = 0; i < 50; i++) ana.say(big)
    await until(() => ana.lines.length === 50, "history")
    const before = ana.marks
    const bruno = await Peer.open(name, "user:bruno")
    expect(bruno.marks).toBe(0)
    await reach(name, (o) => {
      const [ws] = o.ctx.getWebSockets("user:bruno")
      const who = ws?.deserializeAttachment() as Badge
      const send = o as unknown as {
        send(ws: WebSocket | undefined, who: Badge, frame: string): void
      }
      send.send(ws, who, JSON.stringify({ t: "pad", pad: "x".repeat(70_000) }))
    })
    await until(() => bruno.marks === 1, "asked")
    expect(ana.marks).toBe(before)
  })
})

describe("someone who lost the badge", () => {
  test("on leaving because of their own presence, does not get it back or write after a kick", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await limit(name, { maxOwedBytes: 1_000, readMs: 0 })
    const { ws, out } = await deaf(name)
    const here = (state: number) =>
      ws.send(JSON.stringify({ t: "here", state }))
    const seen = () => [...ana.people.values()].map((p) => p.state)
    here(1)
    await until(() => seen().includes(1), "the presence")
    // The room asks for proof at each step: one byte is missing for the next, and the presence
    // frame completes it.
    const badge = await reach(name, ({ ctx, flow }) => {
      const [mine] = ctx.getWebSockets("user:mal")
      const who = mine?.deserializeAttachment() as Badge
      flow.toAll(3 * Flow.STEP)
      flow.mark(who.id)
      flow.toAll(Flow.STEP - 1)
      return who
    })
    here(2)
    expect(await out).toEqual(NOT_READING)
    await (await kick(name, "user:mal")).text()
    here(3)
    const parts = textPartsOf("after a kick")
    ws.send(JSON.stringify({ t: "post", conversation: CHAT, id: "1", parts }))
    await until(
      () =>
        reach(name, ({ strays }) => (strays.get("user:mal")?.count ?? 0) >= 2),
      "both ignored",
    )
    const kept = await reach(name, (o) => {
      const [mine] = o.ctx.getWebSockets("user:mal")
      if (mine) o.remember(mine, badge)
      return mine?.deserializeAttachment()
    })
    expect(kept).toEqual({ gone: "user:mal", id: badge.id })
    ana.say("end")
    await ana.heard("end")
    expect([ana.texts, ana.closed]).toEqual([["end"], null])
    await until(() => ana.people.size === 1, "gone from the presence")
  })
})

describe("someone who ignores the close", () => {
  test("takes a place apart: a dropped network does not lock the person, and three times the limit does", async () => {
    const name = room()
    await (await kick(name, "user:nobody")).text()
    await limit(name, { maxConnections: 3 })
    const out: Promise<object>[] = []
    const start = Date.now()
    for (let round = 0; round < 3; round++) {
      const iat = start + round * 1_000
      for (let i = 0; i < 3; i++) out.push((await deaf(name, { iat })).out)
      await (await kick(name, "user:mal", iat + 500)).text()
    }
    const revoked = { code: Close.kicked, reason: "revoked" }
    expect(await Promise.all(out)).toEqual(Array(9).fill(revoked))
    expect(await linked(name)).toBe(9)
    expect((await info(name)).connections).toBe(0)
    const late = await ticket(name, "user:mal", { iat: start + 4_000 })
    expect(await refusal(name, late)).toEqual({
      code: Close.limited,
      reason: "too many connections",
    })
    expect(await refusal(name, await ticket(name, "user:bruno"))).toBeNull()
  })

  test("the few messages in flight when someone leaves do not add up over the day", async () => {
    const name = room()
    const { ws, out } = await deaf(name)
    await (await kick(name, "user:mal", Date.now() + 1_000)).text()
    await out
    const strays = () => reach(name, (o) => ({ ...o.strays.get("user:mal") }))
    ws.send("x")
    await until(async () => (await strays()).count === 1, "ignored")
    ws.send("x")
    await until(async () => (await strays()).count === 2, "added up")
    await reach(name, (o) => {
      const mine = o.strays.get("user:mal")
      if (mine) mine.since -= 60_000
    })
    ws.send("x")
    await until(async () => (await strays()).count === 1, "started over")
  })

  test("and keeps sending restarts the room, at most once a minute, and it comes back with everything that was saved", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("stays")
    await ana.heard("stays")
    const { ws, out } = await deaf(name)
    await (await kick(name, "user:mal", Date.now() + 1_000)).text()
    expect(await out).toMatchObject({ code: Close.kicked })
    const { bootedAt: before } = await info(name)
    await flood(name, ws)
    expect((await info(name)).bootedAt).toBe(before)
    // A lock from before, already expired and still in the table, cannot count in place of the new
    // one.
    const old = "INSERT INTO used (id, until) VALUES ('flood:user:mal', ?)"
    await inside(name, (sql) => sql.exec(old, Date.now() - 1))
    await restarted(name, ws)
    expect(await linked(name)).toBe(0)
    expect((await Peer.open(name, "user:bruno")).texts).toEqual(["stays"])
    const iat = Date.now() + 2_000
    expect(
      await refusal(name, await ticket(name, "user:mal", { iat })),
    ).toEqual({ code: Close.limited, reason: "flooding" })
  })

  test("and the room has already deleted itself: it restarts just the same, and remembers who it was until that expires", async () => {
    const name = room()
    const { ws, out } = await deaf(name)
    await (await kick(name, "user:mal", Date.now() + 1_000)).text()
    await out
    await inside(name, (sql) => sql.exec("DELETE FROM kicks"))
    expect(await expire(name)).toMatchObject({ expired: true })
    expect(await linked(name)).toBe(1)
    await flood(name, ws)
    await restarted(name, ws)
    expect(await linked(name)).toBe(0)
    // The room that starts now schedules the first sweep, which is what sets the deadline right.
    await runDurableObjectAlarm(stubOf(name))
    const alarm = await inside(name, (_, state) => state.storage.getAlarm())
    expect(alarm).toBeGreaterThan(Date.now() + 590_000)
    expect(await refusal(name, await ticket(name, "user:mal"))).toEqual({
      code: Close.limited,
      reason: "flooding",
    })
  })

  test("and the delivery that was under way does not wait for the penalty to go again", async () => {
    const name = room()
    const { ws, out } = await deaf(name)
    await (await kick(name, "user:mal", Date.now() + 1_000)).text()
    await out
    const api = mockApi()
    const real = api.handle.bind(api)
    const { promise, resolve } = Promise.withResolvers<void>()
    let posts = 0
    api.handle = async (request) => {
      if (request.url.endsWith("/sync") && ++posts) await promise
      return real(request)
    }
    await (await sayAs(name, "one")).text()
    await until(() => posts, "in flight")
    await flood(name, ws)
    await restarted(name, ws)
    const alarm = await inside(name, (_, state) => state.storage.getAlarm())
    expect(alarm).toBeLessThanOrEqual(Date.now() + 60_000)
    resolve()
  })

  test("and wakes a room that has already deleted itself: the warning still says which one", async () => {
    const name = room()
    const error = vi.spyOn(console, "error")
    const { ws, out } = await deaf(name)
    await (await kick(name, "user:mal", Date.now() + 1_000)).text()
    await out
    await inside(name, (sql) => sql.exec("DELETE FROM kicks"))
    expect(await expire(name)).toMatchObject({ expired: true })
    await evictDurableObject(stubOf(name))
    await tweak(name, { bootedAt: Date.now() - 60_001 })
    for (let i = 0; i < 1_000; i++) ws.send("x")
    const lines = () =>
      error.mock.calls.map(([line]) => JSON.parse(String(line)))
    const flooded = () => lines().find((l) => l.ev === "flood-after-close")
    expect(await until(flooded, "the warning", 10_000)).toMatchObject({
      room: name,
    })
  })
})
