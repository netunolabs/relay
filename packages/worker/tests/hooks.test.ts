import { evictDurableObject, runInDurableObject } from "cloudflare:test"
import { Close } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Conversation } from "../src/conversation/conversation.ts"
import {
  type ConversationInsides,
  expire,
  type FakeApi,
  inConversation,
  info,
  kick,
  limit,
  mockApi,
  Peer,
  room,
  StoppedMeter,
  sayAs,
  stubOf,
  textPartsOf,
  tweak,
  until,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** What the room offers its blocks. */
interface Insides {
  dayIsFull(bytes: number): boolean
  charge(person: string, bytes: number): boolean
  broadcast(frame: string, except?: WebSocket): void
}

const within = <T>(name: string, run: (room: Insides) => T) =>
  runInDurableObject(stubOf(name), (o: DurableObject) =>
    run(o as unknown as Insides),
  ) as Promise<T>

const delivered = (name: string) =>
  until(async () => {
    const { seq, pending } = await info(name)
    return seq > 0 && pending === 0
  }, "delivered")

const ANA = { sub: "user:ana" }
const saved = (id: string) =>
  JSON.stringify({ id, parts: textPartsOf(id), status: "done" })

describe("a step that saves several entries", () => {
  test("undone midway, does not skip a number or spend the day", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("first")
    await delivered(name)
    const [before, after, error] = await inConversation(name, (o) => {
      const count = () => [o.log.seq, o.log.spentToday()]
      const was = count()
      let failure = ""
      try {
        o.atomically(() => {
          o.append("message", ANA, saved("one"))
          o.append("message", ANA, saved("two"))
          throw new Error("the disk is full")
        })
      } catch (e) {
        failure = String(e)
      }
      return [was, count(), failure]
    })
    expect(error).toContain("the disk is full")
    expect(after).toEqual(before)
    ana.say("later")
    await until(() => api.log(name).length === 2, "delivered")
    expect(api.texts(name)).toEqual(["first", "later"])
    expect((await info(name)).stopped).toBeNull()
  })

  test("whole, returns what the step returned, and everything is delivered", async () => {
    const name = room()
    await Peer.open(name, "user:ana")
    const seqs = await inConversation(name, (o) =>
      o.atomically(() =>
        ["one", "two"].map((id) => o.append("message", ANA, saved(id))),
      ),
    )
    expect(seqs).toEqual([1, 2])
    await until(() => api.log(name).length === 2, "delivered")
    expect(api.texts(name)).toEqual(["one", "two"])
  })
})

describe("a block that is back", () => {
  /** Notes what was already in place each time it comes back. */
  function onRestored() {
    const seen: { room: string; seq: number; rows: number }[] = []
    interface Back extends ConversationInsides {
      restored(): void
      host: { room(): string }
    }
    const proto = Conversation.prototype as unknown as Back
    vi.spyOn(proto, "restored").mockImplementation(function (this: Back) {
      const rows = this.log.after(0, 100, Infinity).length
      seen.push({ room: this.host.room(), seq: this.log.seq, rows })
    })
    return (name: string) =>
      seen.filter((s) => s.room === name).map(({ seq, rows }) => [seq, rows])
  }

  test("on waking and on coming back from the API, tells once, with the log in place", async () => {
    const [name, times] = [room(), onRestored()]
    const ana = await Peer.open(name, "user:ana")
    expect(times(name)).toEqual([[0, 0]])
    ana.say("a")
    ana.say("b")
    await delivered(name)
    await evictDurableObject(stubOf(name))
    expect((await info(name)).seq).toBe(2)
    expect(times(name)).toEqual([
      [0, 0],
      [2, 2],
    ])
    ana.ws.close(1000)
    await until(async () => (await expire(name)).expired, "expired")
    await Peer.open(name, "user:bruno")
    expect(times(name).slice(2)).toEqual([[2, 2]])
  })

  test("without the state from the API, or with only a kick, is not back yet", async () => {
    const [name, times] = [room(), onRestored()]
    api.state = "down"
    expect(await (await sayAs(name, "x")).json()).toEqual({
      code: "unavailable",
    })
    await (await kick(name, "user:eve")).text()
    await evictDurableObject(stubOf(name))
    expect((await info(name)).loaded).toBe(false)
    expect(times(name)).toEqual([])
  })
})

describe("the full day", () => {
  test("warns once a day, and not at each refusal", async () => {
    const name = room()
    await Peer.open(name, "user:ana")
    await limit(name, { maxDayBytes: 100 })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const warnings = () =>
      error.mock.calls.filter(
        ([text]) => text.includes("day-full") && text.includes(name),
      ).length
    const ask = (bytes: number) => within(name, (o) => o.dayIsFull(bytes))
    expect([await ask(100), warnings()]).toEqual([false, 0])
    for (let i = 0; i < 3; i++) expect(await ask(101)).toBe(true)
    expect(warnings()).toBe(1)
    expect(await ask(1)).toBe(false)
    expect([await ask(101), warnings()]).toEqual([true, 1])
  })
})

describe("the people in the room", () => {
  test("a frame passed on to the others does not go back to its sender", async () => {
    const name = room()
    const all = await Promise.all(
      ["ana", "bruno", "carla"].map((p) => Peer.open(name, `user:${p}`)),
    )
    const [ana, ...others] = all as [Peer, Peer, Peer]
    await tweak(name, {
      received(this: Insides, ws: WebSocket) {
        this.broadcast('{"t":"others"}', ws)
        this.broadcast('{"t":"all"}')
      },
    })
    ana.send({ t: "x" })
    const got = (p: Peer) =>
      p.frames.map((f) => f.t).filter((t) => t === "others" || t === "all")
    await until(() => all.every((p) => got(p).includes("all")), "heard by all")
    expect(got(ana)).toEqual(["all"])
    for (const p of others) expect(got(p)).toEqual(["others", "all"])
  })

  test("what arrives through the API spends the same limit as the connection of whoever answers for it", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    await tweak(name, { meter: new StoppedMeter({ messages: 60, bytes: 100 }) })
    const charge = (person: string) =>
      within(name, (o) => o.charge(person, 7_900))
    expect([await charge("user:ana"), await charge("user:ana")]).toEqual([
      ...[true, false],
    ])
    ana.say("without a limit")
    expect(await ana.out()).toMatchObject({ code: Close.limited })
    bruno.say("with a limit")
    await bruno.heard("with a limit")
    expect(await charge("user:carla")).toBe(true)
  })
})
