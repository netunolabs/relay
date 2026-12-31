import { MAX_TICKET_MS } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { Meter } from "../src/room/meter.ts"
import {
  AGENT,
  agentOf,
  agentsOf,
  hasten,
  OK,
  peopleIn,
  show,
  tablesOf,
} from "./agent-peer.ts"
import { agentWrites, DocPeer, limits, roomText } from "./doc-peer.ts"
import {
  inside,
  kick,
  mockApi,
  Peer,
  room,
  StoppedMeter,
  tweak,
  until,
  wiki,
} from "./harness.ts"

beforeEach(() => {
  mockApi()
})

const SECOND = 1_000
const refused = (status: number, code: string) => [status, { code }]
const shows = (peer: Pick<Peer, "people">, want: object) =>
  until(
    () => {
      const [state, kit] = [agentOf(peer)?.state, agentOf(peer)?.kit]
      return JSON.stringify({ state, kit }) === JSON.stringify(want)
    },
    `agent with ${JSON.stringify(want)}`,
  )

describe("an agent shown through the API", () => {
  test("shows up without opening any block, for those there and for those who enter", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const presence = { status: "reading", page: { id: 7 } }
    const more = { ttlMs: 600_000, level: "read", typing: "chat" }
    const sent = { ...presence, nothing: null }
    expect(await show(name, { ...more, presence: sent })).toEqual(OK)
    const face = await until(() => agentOf(ana), "agent")
    expect(face).toStrictEqual({
      ...{ id: expect.any(String), actor: AGENT, by: "user:ana" },
      ...{ name: "Writer", level: "read", state: presence },
      kit: { cursor: null, typing: "chat" },
    })
    const bruno = await Peer.open(name, "user:bruno")
    expect(agentsOf(bruno)).toEqual([face])
  })

  test("with only the name, shows up as a writer and without sharing anything", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    expect(await show(name)).toEqual(OK)
    expect(await until(() => agentOf(ana), "agent")).toMatchObject({
      ...{ level: "write", state: null, kit: null },
    })
  })

  test("called again, is the same one: the keys are joined, and what was not said stays", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const first = { a: 1, b: { c: 1 } }
    await show(name, { level: "read", presence: first, typing: "chat" })
    const { id } = await until(() => agentOf(ana), "agent")
    const kit = { cursor: null, typing: "chat" }
    await shows(ana, { state: first, kit })
    await show(name, { presence: { a: null, b: { d: 2 }, e: 3 } })
    await shows(ana, { state: { b: { d: 2 }, e: 3 }, kit })
    expect(agentOf(ana)).toMatchObject({ id, level: "read" })
    await show(name, { name: "Reviewer", typing: null })
    await shows(ana, { state: { b: { d: 2 }, e: 3 }, kit: null })
    expect(agentsOf(ana)).toMatchObject([{ id, name: "Reviewer" }])
    await show(name, { presence: { b: null, e: null }, level: "write" })
    await shows(ana, { state: null, kit: null })
    expect(agentsOf(ana)).toMatchObject([{ id, level: "write" }])
  })

  test("for two people is two, and one leaves without the other", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await show(name, { presence: { n: 1 } })
    await show(name, { by: "user:bia", presence: { n: 2 } })
    await until(() => agentsOf(ana).length === 2, "both")
    expect(new Set(agentsOf(ana).map((a) => a.id)).size).toBe(2)
    await show(name, { ttlMs: 0 })
    await until(() => agentsOf(ana).length === 1, "one left")
    expect(agentOf(ana)).toMatchObject({ by: "user:bia", state: { n: 2 } })
  })

  test("with the deadline passed, starts over, and the screen does not see two", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await show(name, { presence: { a: 1 }, level: "read", typing: "chat" })
    const { id } = await until(() => agentOf(ana), "agent")
    await hasten(name, 60_000)
    expect(await peopleIn(name)).toMatchObject([{ actor: "user:ana" }])
    await show(name, { presence: { b: 2 } })
    await shows(ana, { state: { b: 2 }, kit: null })
    expect(agentsOf(ana)).toMatchObject([{ id, level: "write" }])
  })
})

describe("what does not fit", () => {
  test("malformed answers 400, and leaves no table", async () => {
    const name = room()
    for (const change of [
      ...[
        { actor: "user:ana" },
        { by: undefined },
        { ttlMs: 999 },
        { presence: [] },
      ],
      ...[
        { ttlMs: 3_600_001 },
        { iat: Date.now() + 60_000 },
        { name: "x".repeat(201) },
      ],
    ])
      expect(await show(name, change)).toEqual(refused(400, "bad_request"))
    expect(await tablesOf(name)).toEqual([])
  })

  test("with an old permission, or one from before a kick, answers 403", async () => {
    const name = room()
    const at = Date.now()
    const old = { iat: at - MAX_TICKET_MS - 60_000 }
    expect(await show(name, old)).toEqual(refused(403, "expired"))
    await kick(name, "user:ana", at)
    expect(await show(name, { iat: at })).toEqual(refused(403, "revoked"))
    await kick(name, "agent:other", at)
    const other = { actor: "agent:other", by: "user:bia", iat: at }
    expect(await show(name, other)).toEqual(refused(403, "revoked"))
    expect(await peopleIn(name)).toEqual([])
    expect(await show(name, { iat: at + 1 })).toEqual(OK)
  })

  test("above the pace answers 429, and spends that of the person the agent acts for", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const meter = new StoppedMeter({ messages: 0.4, bytes: 1_000_000 })
    await tweak(name, { meter })
    const all = [OK, OK, refused(429, "limited")]
    for (const want of all) expect(await show(name)).toEqual(want)
    expect(await show(name, { by: "user:bia" })).toEqual(OK)
    // Leaving does not spend: with the pace full, the agent would stay on the screen.
    expect(await show(name, { ttlMs: 0 })).toEqual(OK)
    expect(ana.closed).toBeNull()
    await tweak(name, { meter: new Meter({ messages: 100, bytes: 20 }) })
    const presence = { a: "x".repeat(2_000) }
    expect(await show(name, { presence })).toEqual(refused(429, "limited"))
    expect(await show(name)).toEqual(OK)
  })

  test("joining more than fits, answers 413, and the previous one goes on", async () => {
    const name = room()
    const [a, b] = ["a", "b"].map((k) => ({ [k]: "x".repeat(2_500) }))
    expect(await show(name, { presence: a })).toEqual(OK)
    expect(await show(name, { presence: b })).toEqual(refused(413, "too_big"))
    expect(await peopleIn(name)).toMatchObject([{ state: a }])
    expect(await show(name, { presence: { a: null, ...b } })).toEqual(OK)
    expect((await peopleIn(name)).map((p) => p.state)).toEqual([b])
  })

  test("is 20 per person and 50 per room, and one already there can always renew", async () => {
    const name = wiki()
    const crowd = (by: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({ actor: `agent:a${i}`, by }))
    const full = refused(429, "limited")
    for (const who of crowd("user:ana", 20))
      expect(await show(name, who)).toEqual(OK)
    expect(await show(name)).toEqual(full)
    for (const who of [...crowd("user:bia", 20), ...crowd("user:caio", 10)])
      expect(await show(name, who)).toEqual(OK)
    expect(await show(name, { by: "user:duda" })).toEqual(full)
    const [first] = crowd("user:ana", 1)
    expect(await show(name, { ...first, presence: { n: 1 } })).toEqual(OK)
    expect(await peopleIn(name)).toHaveLength(50)

    const edit = await agentWrites(name, "text", { by: "user:duda" })
    expect(edit.status).toBe(200)
    expect(await roomText(name)).toBe("text")
    expect(await peopleIn(name)).toHaveLength(50)

    await hasten(name, 60_000)
    expect(await show(name, { by: "user:duda" })).toEqual(OK)
    expect(await peopleIn(name)).toMatchObject([{ by: "user:duda" }])
  })
})

describe("an agent that also edits the doc", () => {
  test("does not lose what it shared, nor the deadline", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    await limits(name, { guestMs: 100 })
    await show(name, {
      presence: { status: "reading" },
      level: "read",
      ttlMs: 600_000,
    })
    const { id } = await until(() => agentOf(ana), "agent")
    await agentWrites(name, "one", { presence: { line: 3 } })
    const all = { status: "reading", line: 3 }
    await shows(ana, { state: all, kit: null })
    expect(agentsOf(ana)).toMatchObject([{ id, level: "write" }])
    await hasten(name, 100)
    await agentWrites(name, "two")
    expect(await peopleIn(name)).toContainEqual(agentOf(ana))
    expect(agentOf(ana)).toMatchObject({ id, state: all })
  })

  test("writes even when what it shows does not fit with what it was showing", async () => {
    const name = wiki()
    const [a, b] = ["a", "b"].map((k) => ({ [k]: "x".repeat(2_500) }))
    await show(name, { presence: a, level: "read" })
    await hasten(name, 25 * SECOND)
    const edit = await agentWrites(name, "text", { presence: b })
    expect(edit.status).toBe(200)
    await hasten(name, 6 * SECOND)
    const [agent, ...more] = await peopleIn(name)
    expect([agent?.state, agent?.level, more]).toEqual([a, "write", []])
  })

  test("stays in sight for ten seconds", async () => {
    const name = wiki()
    const before = Date.now()
    await agentWrites(name, "one")
    const after = Date.now()
    const until = "SELECT json_extract(guest, '$.until') AS at FROM guests"
    const { at } = await inside(name, (sql) =>
      sql.exec<{ at: number }>(until).one(),
    )
    expect(at).toBeGreaterThanOrEqual(before + 10 * SECOND)
    expect(at).toBeLessThanOrEqual(after + 10 * SECOND)
    expect(await peopleIn(name)).toHaveLength(1)
    await hasten(name, 10 * SECOND)
    expect(await peopleIn(name)).toEqual([])
  })

  test("is an agent: a person who edits through the API does not show up", async () => {
    const name = wiki()
    const person = { actor: "user:ana", by: undefined }
    expect((await agentWrites(name, "one", person)).status).toBe(200)
    expect(await peopleIn(name)).toEqual([])
  })
})

describe("the people in the room", () => {
  test("come once per tab, with what each one shares, and the agents", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana", { name: "Ana" })
    const twin = await Peer.open(name, "user:ana", { name: "Ana" })
    const leo = await Peer.open(name, "user:leo", { level: "read" })
    const kit = { cursor: { anchor: 1 }, typing: "chat" }
    ana.send({ t: "here", state: { page: 3 }, kit })
    await until(() => leo.people.get(ana.me)?.state, "published")
    await show(name, { presence: { status: "reading" } })
    await until(() => agentOf(leo), "agent")
    const people = await peopleIn(name)
    expect(new Map(people.map((p) => [p.id, p]))).toEqual(leo.people)
    expect(people).toHaveLength(4)
    const [mine] = people.filter((p) => p.id === ana.me)
    expect(mine).toMatchObject({ name: "Ana", state: { page: 3 }, kit })
    twin.ws.close(1000)
    await until(async () => (await peopleIn(name)).length === 3, "twin left")
  })

  test("in a room that nobody used are none, and nothing of the call stays there", async () => {
    const name = wiki()
    expect(await peopleIn(name)).toEqual([])
    expect(await show(name, { ttlMs: 0, iat: 1_700_000_000_000 })).toEqual(OK)
    expect(await tablesOf(name)).toEqual([])
  })
})
