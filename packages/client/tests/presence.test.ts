import type { Connection, Here } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type Me,
  type Person,
  Presence,
  type PresenceState,
  peopleOf,
  type SharedValue,
  valuesAt,
} from "../src/presence.ts"
import { here, init, pass } from "./fixtures.ts"

let sent: unknown[] = []
let online = true

function presence(initial?: PresenceState) {
  const onChange = vi.fn()
  const send = (frame: string) => {
    if (online) sent.push(JSON.parse(frame))
    return online
  }
  const room = new Presence(send, onChange, initial)
  const people = () => peopleOf(room.peers.values(), room.me)
  const connections = () =>
    [...room.peers.values()].map(({ present }) => present.connection)
  const own = () => room.peers.get(room.me ?? "")
  return { room, onChange, people, connections, own }
}

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  online = true
})
afterEach(() => {
  vi.useRealTimers()
})

const cursor = (at: number) => ({ field: "body", at })

describe("who is in the room", () => {
  test("the old connection of this tab, which the room still lists, is not another person", () => {
    const { room } = presence()
    const ids = () => [...room.peers.keys()]
    room.apply(init([here("a1", "ana"), here("a9", "ana")]))
    room.clear()
    const ghost = here("a1", "ana", null, { cursor: null, typing: "chat" })
    const rest = [here("a9", "ana"), here("b1", "bruno")]
    room.apply(init([here("a2", "ana"), ghost, ...rest]))
    expect(ids()).toEqual(["a2", "a9", "b1"])
    room.apply({ t: "people", set: [ghost], gone: [] })
    room.apply({ t: "people", set: [], gone: ["a1"] })
    expect(ids()).toEqual(["a2", "a9", "b1"])
  })

  test("two tabs are two connections of the same person", () => {
    const { room, people, connections } = presence()
    const bruno = [here("b1", "bruno", { x: 1 }), here("b2", "bruno", { x: 2 })]
    room.apply(init([here("a1", "ana"), ...bruno]))
    expect(connections().map(({ id }) => id)).toEqual(["a1", "b1", "b2"])
    const tab = (id: string, presence = {}) => ({
      ...{ id, level: "write", presence, typing: null },
    })
    const [b1, b2] = [tab("b1", { x: 1 }), tab("b2", { x: 2 })]
    expect(people()).toEqual([
      { id: "user:ana", name: "ana", isMe: true, connections: [tab("a1")] },
      { id: "user:bruno", name: "bruno", isMe: false, connections: [b1, b2] },
    ])
    room.apply({ t: "people", set: [], gone: ["b1"] })
    expect(people()[1]?.connections).toEqual([b2])
    room.apply({ t: "people", set: [], gone: ["b2"] })
    expect(people().map((p) => p.name)).toEqual(["ana"])
    expect([...room.peers.keys()]).toEqual(["a1"])
  })

  test("someone who changes name shows with that of the newest tab, with the old one still open", () => {
    const { room } = presence()
    room.apply(init([here("a1", "ana"), here("b1", "bruno")]))
    const all = (before?: readonly Person[]) =>
      peopleOf(room.peers.values(), "a1", before)
    const before = all()
    const renamed = { ...here("b2", "bruno"), name: "Bruno Dias" }
    room.apply({ t: "people", set: [renamed], gone: [] })
    const after = all(before)
    expect(after.map((p) => p.name)).toEqual(["ana", "Bruno Dias"])
    room.apply({ t: "people", set: [], gone: ["b2"] })
    expect(all(after).map((p) => p.name)).toEqual(["ana", "bruno"])
  })

  test("this person's other tab is also them", () => {
    const { room, people } = presence()
    room.apply(init([here("a2", "ana"), here("a1", "ana")]))
    expect(people()).toMatchObject([{ isMe: true, connections: [{}, {}] }])
  })

  test("each connection says whether it can write", () => {
    const { room, connections } = presence()
    const lia = here("b1", "lia", null, null, "read")
    room.apply(init([here("a1", "ana"), lia]))
    expect(connections().map((c) => c.level)).toEqual(["write", "read"])
    room.apply({ t: "people", set: [{ ...lia, level: "write" }], gone: [] })
    expect(connections().map((c) => c.level)).toEqual(["write", "write"])
  })

  test("an agent says who it acts for", () => {
    const { room, people } = presence()
    const agent = { ...here("g1", "x"), actor: "agent:nina", by: "user:ana" }
    room.apply(init([here("a1", "ana"), agent]))
    const who = { id: "agent:nina", by: "user:ana" }
    expect(room.peers.get("g1")?.present.person).toMatchObject(who)
    expect(people()[1]).toMatchObject(who)
  })

  test("an agent that works for two people is a single one, with two entries", () => {
    const { room, people } = presence()
    const nina = { actor: "agent:nina", name: "Nina" }
    const [one, two] = ["ana", "bia"].map((name, i) => ({
      ...{ ...here(`g${i}`, name, { for: name }), ...nina },
      by: `user:${name}`,
    })) as [Here, Here]
    room.apply(init([here("a1", "ana"), one, two]))
    const entry = ({ by, presence }: Connection) => [by, presence]
    const [, agent] = people()
    expect([people().length, agent?.connections.map(entry)]).toEqual([
      2,
      [
        ["user:ana", { for: "ana" }],
        ["user:bia", { for: "bia" }],
      ],
    ])
    room.apply({ t: "people", set: [], gone: [one.id] })
    expect(people()[1]?.connections.map(entry)).toEqual([
      ["user:bia", { for: "bia" }],
    ])
  })

  test("what is not an object does not reach the screen, nor a `kit` that makes no sense", () => {
    const { room, connections } = presence()
    room.apply(
      init([
        here("a1", "ana"),
        here("b1", "bruno", "loose", "loose"),
        here("c1", "carla", ["list"], { typing: "a bad name" }),
        here("d1", "davi", null, { cursor: cursor(1), future: true }),
      ]),
    )
    expect(connections().map((c) => c.presence)).toEqual([{}, {}, {}, {}])
    const nothing = { cursor: null, typing: null }
    expect([...room.peers.values()].map((p) => p.kit)).toEqual([
      ...Array(3).fill(nothing),
      { cursor: cursor(1), typing: null },
    ])
  })

  test("a repeated frame returns the same references, and tells nobody", () => {
    const { room, onChange } = presence()
    room.apply(init([here("a1", "ana"), here("b1", "bruno", { x: 1 })]))
    const { peers } = room
    onChange.mockClear()
    room.apply({ t: "people", set: [here("b1", "bruno", { x: 1 })], gone: [] })
    room.apply({ t: "people", set: [], gone: ["nobody"] })
    expect(room.peers).toBe(peers)
    expect(onChange).not.toHaveBeenCalled()
  })

  test("whoever did not change stays the same object when another changes", () => {
    const { room } = presence()
    const all = [here("a1", "ana"), here("b1", "bruno"), here("c1", "carla")]
    room.apply(init(all))
    const people = (before?: readonly Person[]) =>
      peopleOf(room.peers.values(), "a1", before)
    const before = people()
    room.apply({ t: "people", set: [here("c1", "carla", { x: 9 })], gone: [] })
    const after = people(before)
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
    expect(after[2]?.connections[0]?.presence).toEqual({ x: 9 })
    expect(people(after)).toBe(after)
  })

  test("a moving doc cursor does not change the `present` of whoever moves it", () => {
    const { room } = presence()
    room.apply(init([here("a1", "ana"), here("b1", "bruno", { x: 1 })]))
    const before = room.peers.get("b1")
    const moved = here("b1", "bruno", { x: 1 }, { cursor: cursor(7) })
    room.apply({ t: "people", set: [moved], gone: [] })
    const after = room.peers.get("b1")
    expect(after?.kit.cursor).toEqual(cursor(7))
    expect(after).not.toBe(before)
    expect(after?.present).toBe(before?.present)
  })

  test("coming back with another id does not leave the old connection on the screen", () => {
    const { room, people } = presence()
    room.apply(init([here("a1", "ana"), here("b1", "bruno")]))
    room.apply(init([here("a2", "ana"), here("b1", "bruno")]))
    expect([...room.peers.keys()]).toEqual(["a2", "b1"])
    expect(people().map((p) => p.isMe)).toEqual([true, false])
  })
})

describe("what other connections share under a key", () => {
  /** Reads a key, with the list read before. */
  function reading(...others: Here[]) {
    const { room } = presence()
    room.apply(init([here("a1", "ana", { at: 0 }), ...others]))
    const me: Me = { id: "user:ana", name: null, level: null, presence: {} }
    const view = () => ({
      me,
      others: [...room.peers.values()]
        .map(({ present }) => present)
        .filter(({ connection }) => connection.id !== room.me),
    })
    const lists = new Map<string, readonly SharedValue[]>()
    const read = (key: string) => {
      const list = valuesAt(view(), key, lists.get(key))
      lists.set(key, list)
      return list
    }
    const say = (...set: Here[]) => room.apply({ t: "people", set, gone: [] })
    return { read, say }
  }

  test("a thousand steps of one cursor leave the other objects and the other keys as they are", () => {
    const { read, say } = reading(
      here("b1", "bruno", { at: 0, block: "b" }),
      here("c1", "carla", { at: 0, block: "c" }),
    )
    const [, carla] = read("at")
    const blocks = read("block")
    for (let at = 1; at <= 1_000; at++) {
      const before = read("at")
      say(here("b1", "bruno", { at, block: "b" }))
      const [bruno, other] = read("at")
      expect(bruno?.value).toBe(at)
      expect(bruno).not.toBe(before[0])
      expect(other).toBe(carla)
      expect(read("block")).toBe(blocks)
    }
  })

  test("an equal object that arrives again is the previous one", () => {
    const { read, say } = reading(here("b1", "bruno", { at: { x: 1 } }))
    const before = read("at")
    say(here("b1", "bruno", { at: { x: 1 }, z: 1 }))
    expect(read("at")).toBe(before)
  })

  test("another person entering does not touch who was already there", () => {
    const { read, say } = reading(here("b1", "bruno", { at: 1 }))
    const [bruno] = read("at")
    say(here("c1", "carla", { at: 2 }))
    expect(read("at")).toHaveLength(2)
    expect(read("at")[0]).toBe(bruno)
  })

  test("a new name, or another person behind the agent, is another object", () => {
    const nina = {
      ...here("g1", "nina", { at: 1 }),
      ...{ actor: "agent:nina", by: "user:ana" },
    }
    const { read, say } = reading(nina)
    const [first] = read("at")
    say({ ...nina, name: "Nina" })
    const [renamed] = read("at")
    expect(renamed).not.toBe(first)
    say({ ...nina, name: "Nina", by: "user:bia" })
    expect(read("at")[0]?.person).toEqual({
      ...{ id: "agent:nina", name: "Nina", by: "user:bia", isMe: false },
    })
  })
})

describe("what this tab shares", () => {
  test("counts at once, and an old echo from the room does not undo it", () => {
    const { room, own } = presence()
    room.apply(init([here("a1", "ana")]))
    room.update({ x: 1 })
    room.setKit({ typing: "chat" })
    room.update({ x: 2 })
    const connection = { presence: { x: 2 }, typing: "chat" }
    expect(own()?.present).toMatchObject({ connection })
    room.apply({ t: "people", set: [here("a1", "ana", { x: 1 })], gone: [] })
    expect(own()?.present).toMatchObject({ connection })
  })

  test("merges at the top level, and only there", () => {
    const { room } = presence({ a: 1, at: { x: 1, y: 1 } })
    room.update({ at: { x: 2 }, b: new Date(0) })
    expect(room.mine).toEqual({
      a: 1,
      at: { x: 2 },
      b: "1970-01-01T00:00:00.000Z",
    })
    room.update({ a: undefined })
    expect(Object.keys(room.mine)).toEqual(["at", "b"])
  })

  test("a thousand changes in a loop become few frames, and the last value goes out", async () => {
    const { room, own } = presence()
    room.apply(init([here("a1", "ana")]))
    const begun = Date.now()
    for (let i = 1; i <= 1_000; i++) {
      room.update({ x: i })
      room.setKit({ cursor: cursor(i) })
      expect(own()?.present.connection.presence).toEqual({ x: i })
      if (i % 5 === 0) await pass(1)
    }
    const spent = Date.now() - begun
    expect(sent.length).toBeLessThanOrEqual(Math.ceil(spent / 80) + 1)
    expect(sent.length).toBeGreaterThan(1)
    await pass(80)
    expect(sent.at(-1)).toEqual({
      t: "here",
      state: { x: 1_000 },
      kit: { cursor: cursor(1_000), typing: null },
    })
    const { length } = sent
    await pass(10_000)
    expect(sent).toHaveLength(length)
  })

  test("at the same instant, the thousand are a single frame, with `state` and `kit`", async () => {
    const { room } = presence()
    for (let i = 1; i <= 1_000; i++) room.update({ x: i })
    room.setKit({ typing: "chat" })
    await pass(80)
    expect(sent).toEqual([
      {
        t: "here",
        state: { x: 1_000 },
        kit: { cursor: null, typing: "chat" },
      },
    ])
  })

  test("only what changed goes, and the same value does not go out again", async () => {
    const { room } = presence()
    const state = { x: 1 }
    room.update(state)
    await pass(80)
    room.update({ x: 1 })
    await pass(80)
    // An object the caller reuses also counts as a change.
    state.x = 2
    room.update(state)
    await pass(80)
    room.setKit({ typing: "chat" })
    await pass(80)
    room.setKit({ typing: null })
    await pass(80)
    expect(sent).toEqual([
      { t: "here", state: { x: 1 } },
      { t: "here", state: { x: 2 } },
      { t: "here", kit: { cursor: null, typing: "chat" } },
      { t: "here", kit: null },
    ])
  })

  test("what changed and changed back before its time does not go out", async () => {
    const { room } = presence({ x: 1 })
    room.announce()
    room.update({ x: 2 })
    room.update({ x: 1 })
    await pass(1_000)
    expect(sent).toHaveLength(1)
  })

  test("above 4,000 characters it does not go out, and the previous one still counts", async () => {
    const { room, onChange } = presence()
    // The quotes, the braces and the name count: it is the room's own count.
    const most = "a".repeat(4_000 - '{"a":""}'.length)
    expect(room.update({ a: most })).toBe(true)
    await pass(80)
    onChange.mockClear()
    expect(room.update({ a: `${most}a` })).toBe(false)
    expect(room.update({ b: 1 })).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
    await pass(1_000)
    expect(sent).toHaveLength(1)
    room.announce()
    expect(sent[1]).toEqual(sent[0])
  })

  test("a cursor that is too big does not go either: the room would close the connection", async () => {
    const { room, own } = presence()
    room.apply(init())
    room.setKit({ cursor: cursor(1) })
    await pass(80)
    room.setKit({ cursor: "a".repeat(1_000) })
    await pass(1_000)
    expect(own()?.kit.cursor).toEqual(cursor(1))
    expect(sent).toHaveLength(1)
  })

  test("the initial one counts before entering, and counts again after leaving for good", () => {
    const { room, onChange } = presence({ block: null })
    expect(room.mine).toEqual({ block: null })
    room.announce()
    expect(sent).toEqual([{ t: "here", state: { block: null } }])
    room.update({ block: "b1" })
    room.clear()
    expect(room.mine).toEqual({ block: "b1" })
    onChange.mockClear()
    room.forget()
    expect(room.mine).toEqual({ block: null })
    expect(vi.getTimerCount()).toBe(0)
  })

  test("a clock that goes back one hour does not hold what is still to go out", async () => {
    const { room } = presence()
    room.update({ x: 1 })
    await pass(80)
    vi.setSystemTime(Date.now() - 3_600_000)
    room.update({ x: 2 })
    await pass(80)
    expect(sent).toEqual([
      { t: "here", state: { x: 1 } },
      { t: "here", state: { x: 2 } },
    ])
  })

  test("what did not go out without a connection goes on coming back, and nothing is not announced", async () => {
    const { room, own } = presence()
    room.announce()
    online = false
    room.update({ x: 7 })
    await pass(1_000)
    expect(sent).toEqual([])
    online = true
    room.apply(init([here("a2", "ana")]))
    room.announce()
    expect(sent).toEqual([{ t: "here", state: { x: 7 } }])
    expect(own()?.present.connection.presence).toEqual({ x: 7 })
    await pass(1_000)
    expect(sent).toHaveLength(1)
  })
})
