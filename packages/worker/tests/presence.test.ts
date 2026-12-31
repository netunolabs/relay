import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test"
import {
  Close,
  type Here,
  MAX_KIT_CHARS,
  MAX_STATE_CHARS,
  type PeopleFrame,
  type PeopleState,
  packOpen,
  peopleOf,
  presentOf,
} from "@netunolabs/relay-contract"
import type { Claims } from "@netunolabs/relay-contract/ticket"
import { beforeEach, describe, expect, test } from "vitest"
import type { Badge } from "../src/room/door.ts"
import { peopleIn } from "./agent-peer.ts"
import { Tab } from "./conversation-peer.ts"
import {
  callRelay,
  inside,
  internal,
  mockApi,
  Peer,
  room,
  stubOf,
  until,
  wait,
} from "./harness.ts"

beforeEach(() => {
  mockApi()
})

const HOUR = 3_600_000
const NONE = new Uint8Array()
const jsonLength = (v: unknown) => JSON.stringify(v).length

const people = (n: number) => Array.from({ length: n }, (_, i) => `user:p${i}`)
const peopleFrames = (p: Peer) =>
  p.frames.filter((f) => f.t === "people") as unknown as PeopleFrame[]
const departures = (p: Peer) => peopleFrames(p).filter((f) => f.gone.length > 0)
const sees = (p: Peer, other: Peer, state: unknown) =>
  until(
    () =>
      JSON.stringify(p.people.get(other.me)?.state) === JSON.stringify(state),
    `state ${JSON.stringify(state)}`,
  )

interface Frames {
  everyMs: number
  timer: ReturnType<typeof setTimeout>
  flush(): void
}

const framesOf = <T>(name: string, run: (frames: Frames) => T) =>
  runInDurableObject(stubOf(name), (o: DurableObject) =>
    run((o as unknown as { presence: Frames }).presence),
  ) as Promise<T>

const slowFrames = (name: string, everyMs: number) =>
  framesOf(name, (frames) => void Object.assign(frames, { everyMs }))

/** From now on, a frame only ends when `endFrame` says so. */
const holdFrames = (name: string) => slowFrames(name, 60_000)
const endFrame = (name: string) =>
  framesOf(name, (frames) => {
    clearTimeout(frames.timer)
    frames.flush()
  })

describe("the frames", () => {
  test("a hundred people entering together cost each one only a few", async () => {
    const name = room()
    await slowFrames(name, 500)
    const began = Date.now()
    const all = await Promise.all(people(100).map((p) => Peer.open(name, p)))
    await until(() => all.every((p) => p.people.size === 100), "all see all")
    const elapsed = Date.now() - began
    const most = Math.max(...all.map((p) => peopleFrames(p).length))
    expect(most).toBeLessThanOrEqual(1 + elapsed / 500)
    for (const p of all)
      expect(new Set([...p.people.values()].map((h) => h.actor)).size).toBe(100)
  })

  test("several moves in one frame become one, with the last state", async () => {
    const name = room()
    await holdFrames(name)
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    for (let x = 0; x < 10; x++) ana.here({ x })
    const states = async () => (await peopleIn(name)).map((p) => p.state)
    await until(
      async () => JSON.stringify(await states()).includes('{"x":9}'),
      "the last move",
    )
    await endFrame(name)
    await sees(bruno, ana, { x: 9 })
    const moves = peopleFrames(bruno)
      .flatMap((f) => f.set)
      .filter((h) => h.id === ana.me && h.state !== null)
    expect(moves.map((h) => h.state)).toEqual([{ x: 9 }])
  })

  test("someone who enters and leaves within one frame does not stay on anyone's screen", async () => {
    const name = room()
    await holdFrames(name)
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    const carla = await Peer.open(name, "user:carla")
    expect(carla.people.has(bruno.me)).toBe(true)
    bruno.ws.close(1000)
    await until(async () => (await peopleIn(name)).length === 2, "bruno left")
    await endFrame(name)
    await until(() => departures(carla).length, "carla told")
    await until(() => ana.people.has(carla.me), "ana told")
    expect([...carla.people.keys()].sort()).toEqual([ana.me, carla.me].sort())
    expect([...ana.people.keys()].sort()).toEqual([ana.me, carla.me].sort())
    const shown = peopleFrames(ana).flatMap((f) => f.set)
    expect(shown.map((h) => h.actor)).not.toContain("user:bruno")
  })

  test("a frame brings only who changed", async () => {
    const name = room()
    const [ana, bruno] = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:bruno"),
    ]
    await Peer.open(name, "user:carla")
    const both = [ana, bruno]
    await until(() => both.every((p) => p.people.size === 3), "everyone")
    const { length } = peopleFrames(bruno)
    ana.here("kb")
    await sees(bruno, ana, "kb")
    expect(peopleFrames(bruno).slice(length)).toEqual([
      { t: "people", set: [bruno.people.get(ana.me)], gone: [] },
    ])
  })
})

describe("what each one shares", () => {
  test("survives sleep, and the woken room keeps telling the others", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    ana.here({ screen: "kb" })
    await sees(bruno, ana, { screen: "kb" })
    await evictDurableObject(stubOf(name))
    const carla = await Peer.open(name, "user:carla")
    expect(carla.people.get(ana.me)?.state).toEqual({ screen: "kb" })
    expect(carla.people.size).toBe(3)
    ana.here({ screen: "chat" })
    await sees(bruno, ana, { screen: "chat" })
    await evictDurableObject(stubOf(name))
    bruno.ws.close(1000)
    await until(() => !ana.people.has(bruno.me), "bruno left")
    expect([ana.closed, carla.closed]).toEqual([null, null])
  })

  test("is any JSON, and arrives equal", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    const all = [
      ...[[1, [2, { a: [] }], null], { a: { b: { c: [true, 1.5] } } }],
      ...[{}, [], "", 0, false, "语 🚀", { __proto__x: 1, toJSON: "x" }],
    ]
    for (const state of all) {
      ana.here(state)
      await sees(bruno, ana, state)
      expect(bruno.people.get(ana.me)?.state).toEqual(state)
    }
    const late = await Peer.open(name, "user:carla")
    expect(late.people.get(ana.me)?.state).toEqual(all.at(-1))
    expect(ana.closed).toBeNull()
  })

  test("the app's `state` and the client's `kit` are separate: what the frame lacks stays, and null deletes", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    const steps: [object, state: unknown, kit: unknown][] = [
      [{ state: { a: 1 }, kit: { cursor: 1 } }, { a: 1 }, { cursor: 1 }],
      [{ kit: { cursor: 2 } }, { a: 1 }, { cursor: 2 }],
      [{ state: { b: 1 } }, { b: 1 }, { cursor: 2 }],
      [{ state: null }, null, { cursor: 2 }],
      [{ state: [1] }, [1], { cursor: 2 }],
      [{ kit: null }, [1], null],
      [{}, [1], null],
    ]
    // The entry frame arrives after she opens, and would count as that of the first change.
    await until(() => peopleFrames(bruno).length, "settled")
    for (const [change, state, kit] of steps) {
      const { length } = peopleFrames(bruno)
      ana.send({ t: "here", ...change })
      await until(() => peopleFrames(bruno).length > length, "told")
      expect(bruno.people.get(ana.me), JSON.stringify(change)).toMatchObject({
        ...{ state, kit },
      })
    }
    expect(ana.closed).toBeNull()
  })

  test.each([
    ["state", MAX_STATE_CHARS],
    ["kit", MAX_KIT_CHARS],
  ] as const)(
    "%s fits in %i characters, and one more closes with 4413",
    async (part, max) => {
      const name = room()
      const ana = await Peer.open(name, "user:ana", { name: "語".repeat(200) })
      const bruno = await Peer.open(name, "user:bruno")
      const full = "語".repeat(max - 2)
      ana.send({ t: "here", [part]: full })
      const seen = () => bruno.people.get(ana.me)?.[part] === full
      await until(seen, "the whole of it")
      expect(ana.closed).toBeNull()
      ana.send({ t: "here", [part]: `${full}x` })
      expect(await ana.out()).toEqual({
        code: Close.too_big,
        reason: "presence too big",
      })
      await until(() => !bruno.people.has(ana.me), "ana left")
      expect(bruno.closed).toBeNull()
    },
  )

  test.each(["語", "é", "\u{1F680}", "\uD800", '"', "\u0001"])(
    "in the largest possible badge, full of %j, still fits in the WebSocket attachment",
    async (letter) => {
      const name = room()
      const fill = (max: number) => {
        const times = Math.floor((max - 2) / (jsonLength(letter) - 2))
        return letter.repeat(times)
      }
      const longest = "z".repeat(64)
      const claims: Partial<Claims> = {
        by: `user:${longest}`,
        name: letter.repeat(200 / letter.length),
        editor: 65_535,
      }
      const eve = await Tab.open(name, `agent:${longest}`, claims)
      const conversations = Array.from({ length: 16 }, (_, i) =>
        String(i).padEnd(64, "."),
      )
      for (const conversation of conversations)
        eve.send({ t: "open", block: `conversation:${conversation}` })
      await until(() => eve.of("conversation").length === 16, "all open")
      eve.ws.send(packOpen({ n: 2 ** 32 - 1, editor: 65_535, vector: NONE }))
      await until(() => eve.of("doc").length, "the doc")
      const [state, kit] = [fill(MAX_STATE_CHARS), fill(MAX_KIT_CHARS)]
      eve.send({ t: "here", state, kit })
      const ana = await Tab.open(name, "user:ana")
      const seen = () =>
        [...ana.of("init"), ...ana.of("people")]
          .flatMap((f) => (f.people ?? f.set) as Here[])
          .find((h) => h.state !== null)
      expect(await until(seen, "seen")).toMatchObject({ state, kit })
      expect(eve.closed).toBeNull()
      const [badge] = await inside(name, (_, ctx) =>
        ctx
          .getWebSockets(`agent:${longest}`)
          .map((ws) => ws.deserializeAttachment() as Badge),
      )
      expect(badge?.conversations).toEqual(conversations)
      expect(badge?.doc?.open).toBe(true)
      expect(jsonLength(state) + jsonLength(kit)).toBeGreaterThan(4_980)
    },
  )

  test("a read-only person shares too", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const reader = await Peer.open(name, "user:reader", { level: "read" })
    expect(reader.frames[0]).toMatchObject({
      t: "init",
      me: reader.me,
      level: "read",
    })
    reader.here({ cursor: 1 })
    await sees(ana, reader, { cursor: 1 })
    expect(reader.closed).toBeNull()
  })
})

describe("each one's identity", () => {
  test("comes from the ticket: a person who claims to be an agent, or another person, shows up as themselves", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const eve = await Peer.open(name, "user:eve", {
      ...{ name: "Eve", level: "read" },
    })
    const lie = {
      ...{ actor: "agent:writer", by: "user:ana", name: "Writer" },
      level: "write",
    }
    eve.send({ t: "here", id: ana.me, me: ana.me, ...lie, state: { x: 1 } })
    await sees(ana, eve, { x: 1 })
    const face = {
      ...{ id: eve.me, actor: "user:eve", name: "Eve", level: "read" },
      ...{ state: { x: 1 }, kit: null },
    }
    const late = await Peer.open(name, "user:carla")
    for (const p of [ana, eve, late]) {
      expect(p.people.get(eve.me)).toStrictEqual(face)
      expect(p.people.get(ana.me)).toMatchObject({
        actor: "user:ana",
        name: "user:ana",
        state: null,
      })
    }
  })

  test("someone who changes their name has that of the newest connection, for those there and for those who arrive", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana", { name: "Ana" })
    await wait(2)
    const renamed = await Peer.open(name, "user:ana", { name: "Ana Souza" })
    await wait(2)
    const late = await Peer.open(name, "user:bia", { name: "Bia" })
    const all = [ana, renamed, late]
    await until(() => all.every((p) => p.people.size === 3), "everyone")
    const res = await internal(name, "people")
    const asked = await res.json<PeopleState>()
    const seen = all.map((p) => [...p.people.values()])
    const names = (list: Here[]) =>
      peopleOf(list.map(presentOf)).map((p) => p.name)
    expect([...seen, asked.people].map(names)).toEqual(
      Array(4).fill(["Ana Souza", "Bia"]),
    )
  })

  test("an agent shows up with whoever answers for it", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const agent = await Peer.open(name, "agent:writer", {
      name: "Writer",
      by: "user:bruno",
    })
    agent.send({ t: "here", by: "user:eve", name: "Eve", state: [1] })
    await sees(ana, agent, [1])
    expect(ana.people.get(agent.me)).toStrictEqual({
      id: agent.me,
      actor: "agent:writer",
      by: "user:bruno",
      name: "Writer",
      level: "write",
      state: [1],
      kit: null,
    } satisfies Here)
  })

  test("a frame that is a list closes with 4400: it would show up without an owner", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const eve = await Peer.open(name, "user:eve")
    eve.send([{ t: "here", state: 1 }])
    expect(await eve.out()).toEqual({
      code: Close.bad_message,
      reason: "bad message",
    })
    await until(() => !ana.people.has(eve.me), "eve left")
  })
})

describe("someone who leaves", () => {
  test("the kick of many is one frame for whoever stays, and none for whoever leaves", async () => {
    const name = room()
    const who = people(30)
    const ana = await Peer.open(name, "user:ana")
    const out = await Promise.all(who.map((p) => Peer.open(name, p)))
    await until(() => ana.people.size === 31, "all in")
    const res = await callRelay("kick", { who, rooms: [name], at: Date.now() })
    expect(await res.json()).toEqual({ rooms: 1, closed: 30 })
    await until(() => ana.people.size === 1, "all out")
    for (const p of out) expect((await p.out()).code).toBe(Close.kicked)
    await wait(100)
    expect(out.flatMap(departures)).toEqual([])
    expect(departures(ana).map((f) => f.gone.toSorted())).toEqual([
      out.map((p) => p.me).sort(),
    ])
  })

  test("two tabs are two, and closing one leaves the other", async () => {
    const name = room()
    const bruno = await Peer.open(name, "user:bruno")
    const [one, two] = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana"),
    ]
    one.here(1)
    two.here(2)
    await Promise.all([sees(bruno, one, 1), sees(bruno, two, 2)])
    one.ws.close(1000)
    await until(() => !bruno.people.has(one.me), "one left")
    expect(bruno.people.get(two.me)?.state).toBe(2)
  })

  test("a connection that stopped giving signs is gone, and the new tab of the same person stays", async () => {
    const name = room()
    const bruno = await Peer.open(name, "user:bruno")
    const old = await Peer.open(name, "user:ana")
    const back = await Peer.open(name, "user:ana")
    old.here("old")
    back.here("back")
    await Promise.all([sees(bruno, old, "old"), sees(bruno, back, "back")])
    // Everyone entered an hour ago, and only the last ping of the old one is from then.
    await runInDurableObject(stubOf(name), (_: DurableObject, ctx) => {
      const badgeOf = (ws: WebSocket) => ws.deserializeAttachment() as Badge
      for (const ws of ctx.getWebSockets()) {
        const who = badgeOf(ws)
        ws.serializeAttachment({ ...who, since: who.since - HOUR })
      }
      const pinged = ctx.getWebSocketAutoResponseTimestamp.bind(ctx)
      const hourAgo = new Date(Date.now() - HOUR)
      ctx.getWebSocketAutoResponseTimestamp = (ws) =>
        badgeOf(ws).id === old.me ? hourAgo : pinged(ws)
    })
    await until(() => runDurableObjectAlarm(stubOf(name)), "alarm")
    await until(() => !bruno.people.has(old.me), "ghost removed")
    expect(await old.out()).toEqual({ code: Close.stale, reason: "stale" })
    expect([bruno.closed, back.closed]).toEqual([null, null])
    expect(bruno.people.get(back.me)?.state).toBe("back")
  })
})
