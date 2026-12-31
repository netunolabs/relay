import { listDurableObjectIds } from "cloudflare:test"
import type { Claims } from "@netunolabs/relay-contract/ticket"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Person } from "../../src/people/person.ts"
import { Room } from "../../src/room/room.ts"
import {
  AGENT,
  Agents,
  ConversationTab,
  Tab,
  text,
} from "../conversation-peer.ts"
import {
  callRelay,
  dial,
  env,
  type FakeApi,
  infoOf,
  mockApi,
  refusal,
  room,
  sayAs,
  ticket,
  until,
  wait,
} from "../harness.ts"
import { done, kickOut, personAt, REVOKED, roomsOf, someone } from "./crowd.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const issued = (iat: number, extra: Partial<Claims> = {}) => ({
  ...{ iat, exp: iat + 60_000 },
  ...extra,
})
const bornRooms = async () => (await listDurableObjectIds(env.ROOM)).length

describe("a kick without rooms", () => {
  test("closes both of a person's tabs, in two rooms, and nobody else", async () => {
    const [ana, bruno] = [someone(), someone()]
    const [one, two] = [room(), room()]
    const tabs = [await Tab.open(one, ana), await Tab.open(two, ana)]
    const other = await Tab.open(one, bruno)
    expect(await kickOut(ana)).toEqual(done(2, 2))
    expect(await Promise.all(tabs.map((tab) => tab.out()))).toEqual([
      ...[REVOKED, REVOKED],
    ])
    expect(other.closed).toBeNull()
  })

  test("of someone who never entered answers with zero, and applies to the ticket they already have", async () => {
    const ana = someone()
    const name = room()
    const old = await ticket(name, ana)
    const before = await bornRooms()
    expect(await kickOut(ana)).toEqual(done(0, 0))
    expect(await refusal(name, old)).toEqual(REVOKED)
    expect(await bornRooms()).toBe(before)
  })

  test("of several people tells each room once", async () => {
    const [ana, bruno, carla] = [someone(), someone(), someone()]
    const [one, two] = [room(), room()]
    await Tab.open(one, ana)
    await Tab.open(one, bruno)
    await Tab.open(two, bruno)
    const stays = await Tab.open(two, carla)
    expect(await kickOut([ana, bruno, ana])).toEqual(done(2, 3))
    expect(stays.closed).toBeNull()
  })

  test("lets back in whoever brings a newer ticket, and repeating it does not drop them", async () => {
    const ana = someone()
    const name = room()
    const at = Date.now()
    const first = await Tab.open(name, ana, issued(at))
    expect(await kickOut(ana, { at })).toEqual(done(1, 1))
    await first.out()
    const back = await Tab.open(name, ana, issued(at + 1))
    const elsewhere = await Tab.open(room(), ana, issued(at + 1))
    expect(await kickOut(ana, { at })).toEqual(done(2, 0))
    expect([back.closed, elsewhere.closed]).toEqual([null, null])
  })

  test.each([
    ["everyone", { who: ["*"] }],
    ["a session without saying whose", { who: ["session:s1"] }],
    ["empty rooms", { who: ["user:ana"], rooms: [] }],
  ])("of %s is an invalid request", async (_, asked) => {
    const res = await callRelay("kick", { ...asked, at: Date.now() })
    expect([res.status, await res.json()]).toEqual([
      ...[400, { code: "bad_request" }],
    ])
  })
})

describe("an agent", () => {
  test("that acts for a person goes with them, and the one of another person stays", async () => {
    const [ana, bruno, agent] = [someone(), someone(), someone("agent")]
    const [one, two] = [room(), room()]
    const hers = await Tab.open(one, agent, { by: ana })
    const his = await Tab.open(two, agent, { by: bruno })
    expect(await kickOut(ana)).toEqual(done(1, 1))
    expect([await hers.out(), his.closed]).toEqual([REVOKED, null])
  })

  test("kicked by itself leaves on anyone's behalf, and spares whoever is behind it", async () => {
    const [ana, bruno, agent] = [someone(), someone(), someone("agent")]
    const [one, two, three] = [room(), room(), room()]
    const at = Date.now()
    const his = await Tab.open(one, agent, issued(at, { by: ana }))
    const hers = await Tab.open(two, agent, issued(at, { by: bruno }))
    const person = await Tab.open(one, ana)
    expect(await kickOut(agent, { at })).toEqual(done(2, 2))
    expect([await his.out(), await hers.out()]).toEqual([REVOKED, REVOKED])
    expect(person.closed).toBeNull()
    const old = await ticket(three, agent, issued(at, { by: ana }))
    expect(await refusal(three, old)).toEqual(REVOKED)
  })
})

describe("a session", () => {
  test("goes alone in every room, and the others of the same person stay", async () => {
    const ana = someone()
    const [one, two, three] = [room(), room(), room()]
    const at = Date.now()
    const s1 = (iat = at) => issued(iat, { sid: "s1" })
    const s2 = issued(at, { sid: "s2" })
    const out = [await Tab.open(one, ana, s1()), await Tab.open(two, ana, s1())]
    const stays = await Tab.open(two, ana, s2)
    const agent = await Tab.open(one, AGENT, issued(at, { by: ana }))
    expect(await kickOut("session:s1", { at, person: ana })).toEqual(done(2, 2))
    expect(await Promise.all(out.map((tab) => tab.out()))).toEqual([
      ...[REVOKED, REVOKED],
    ])
    expect([stays.closed, agent.closed]).toEqual([null, null])
    expect(await refusal(three, await ticket(three, ana, s1()))).toEqual(
      REVOKED,
    )
    expect(await refusal(three, await ticket(three, ana, s2))).toBeNull()
    const newer = await ticket(three, ana, s1(at + 1))
    expect(await refusal(three, newer)).toBeNull()
  })

  test("together with another name, each one leaves from where they are", async () => {
    const [ana, bruno] = [someone(), someone()]
    const [one, two] = [room(), room()]
    const hers = await Tab.open(one, ana, { sid: "a1" })
    const his = await Tab.open(two, bruno, { sid: "b1" })
    const asked = await kickOut(["session:a1", bruno], { person: ana })
    expect(asked).toEqual(done(2, 2))
    expect([await hers.out(), await his.out()]).toEqual([REVOKED, REVOKED])
  })
})

/**
 * Holds whoever was about to reach the rooms until released. They have already gone through the
 * index.
 */
function holdAtTheRoom() {
  const real = Room.prototype.fetch
  const state = { held: 0, isOpen: false }
  vi.spyOn(Room.prototype, "fetch").mockImplementation(async function (
    this: Room,
    request: Request,
  ) {
    if (new URL(request.url).pathname === "/connect") {
      state.held++
      while (!state.isOpen) await scheduler.wait(5)
    }
    return real.call(this, request)
  })
  return state
}

/** In the index, the kick comes after `n` entries, and before the others. */
function kickAfter(n: number) {
  const { enter, kick } = Person.prototype
  const state = { asked: 0, passed: 0, isKicked: false }
  // Over RPC, the caller waits for the answer in the same way, whether it is a promise or not.
  vi.spyOn(Person.prototype, "enter").mockImplementation(async function (
    this: Person,
    ...asked: Parameters<typeof enter>
  ) {
    const isLate = state.asked++ >= n
    while (isLate && !state.isKicked) await scheduler.wait(1)
    state.passed++
    return enter.apply(this, asked)
  } as unknown as typeof enter)
  vi.spyOn(Person.prototype, "kick").mockImplementation(function (
    this: Person,
    ...asked: Parameters<typeof kick>
  ) {
    const rooms = kick.apply(this, asked)
    state.isKicked = true
    return rooms
  })
  return state
}

describe("the race with someone who enters a new room", () => {
  test("noted before the kick, they have not reached the room yet, and the room refuses them", async () => {
    const ana = someone()
    const name = room()
    const old = await ticket(name, ana)
    const way = holdAtTheRoom()
    const coming = refusal(name, old)
    await until(() => way.held, "on the way")
    expect(await kickOut(ana)).toEqual(done(1, 0))
    way.isOpen = true
    expect(await coming).toEqual(REVOKED)
    expect((await infoOf(name)).connections).toBe(0)
  })

  test("after the kick, it is the index that refuses them, without waking the room", async () => {
    const ana = someone()
    const name = room()
    const old = await ticket(name, ana)
    await kickOut(ana)
    const before = await bornRooms()
    expect(await refusal(name, old)).toEqual(REVOKED)
    expect(await bornRooms()).toBe(before)
  })

  test("the agent is also noted among the rooms of the person it acts for", async () => {
    const [ana, agent] = [someone(), someone("agent")]
    const name = room()
    const old = await ticket(name, agent, { by: ana })
    const way = holdAtTheRoom()
    const coming = refusal(name, old)
    await until(() => way.held, "on the way")
    expect(await kickOut(ana)).toEqual(done(1, 0))
    way.isOpen = true
    expect(await coming).toEqual(REVOKED)
    expect(Object.keys(await roomsOf(agent))).toEqual([name])
  })

  test.each([0, 1, 10, 19, 20])(
    "of twenty entries, %s go through the index before the kick, and nobody stays in any room",
    async (n) => {
      const ana = someone()
      const at = Date.now()
      const names = Array.from({ length: 20 }, room)
      const tokens = await Promise.all(
        names.map((name) => ticket(name, ana, issued(at))),
      )
      const index = kickAfter(n)
      const dialing = names.map((name, i) => dial(name, tokens[i] ?? ""))
      await until(() => index.passed === n, "n passed")
      expect(await kickOut(ana, { at })).toMatchObject({ body: { rooms: n } })
      for (const ws of await Promise.all(dialing)) ws.accept()
      const left = await Promise.all(
        names.map(async (name) => (await infoOf(name)).connections),
      )
      expect([index.passed, left]).toEqual([20, Array(20).fill(0)])
    },
  )
})

describe("the answer the app asks for on behalf of someone who never opened the room", () => {
  test.each([
    ["from an agent", "agent:reviewer"],
    ["from the app itself", "system:cron"],
  ])("in a message %s, stops when the person leaves", async (_, actor) => {
    const agents = new Agents(api)
    const [ana, bruno] = [someone(), someone()]
    const name = room()
    const tab = await ConversationTab.open(name, bruno)
    const said = await sayAs(name, "summarize", { actor, by: ana, to: [AGENT] })
    expect(said.status).toBe(200)
    const speech = await agents.turn()
    speech.say("once upon")
    await tab.heard("once upon")
    expect(await kickOut(ana)).toEqual(done(1, 0))
    expect(await tab.answered()).toMatchObject([
      { status: "interrupted", reason: "revoked", parts: text("once upon") },
    ])
    await until(() => speech.cancelled, "cancelled")
    expect(tab.closed).toBeNull()
  })
})

test("with more rooms than fit in one request, says which were missed, and repeating with those finishes", async () => {
  const ana = someone()
  const [older, newer] = [
    Array.from({ length: 30 }, room),
    Array.from({ length: 200 }, room),
  ]
  const visit = async (names: string[]) => {
    for (const name of names) await personAt(ana).enter(name, [ana], Date.now())
  }
  await visit(older)
  await wait(5)
  await visit(newer)
  const [first = ""] = older
  const at = Date.now()
  const inside = await Tab.open(first, ana, issued(at))
  const { status, body } = await kickOut(ana, { at })
  const { code, failed } = body as { code: string; failed: string[] }
  expect([status, code, failed.length]).toEqual([502, "incomplete", 30])
  // The most recent ones go first: the person is more likely to be in them.
  expect(failed.toSorted()).toEqual(older.toSorted())
  expect(inside.closed).toBeNull()
  const again = { who: [ana], rooms: failed, at }
  expect((await callRelay("kick", again)).status).toBe(200)
  expect(await inside.out()).toEqual(REVOKED)
})
