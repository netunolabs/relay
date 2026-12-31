import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { DOC } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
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
import { agentWrites, DocPeer } from "./doc-peer.ts"
import {
  expire,
  type FakeApi,
  info,
  inside,
  internal,
  kick,
  limit,
  mockApi,
  Peer,
  room,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const MINUTE = 60_000
// The room schedules the alarm one step after the request: fired before that, it would be scheduled
// again.
const ring = async (name: string) => {
  await inside(name, () => scheduler.wait(1))
  return runDurableObjectAlarm(stubOf(name))
}
const sleep = (name: string) => evictDurableObject(stubOf(name))
const alarmAt = (name: string) =>
  inside(name, (_, state) => state.storage.getAlarm())
const gone = (peer: Pick<Peer, "people">) =>
  until(() => !agentOf(peer), "agent gone")

// Without reading the answer, the room would never sleep.
const erase = async (name: string, what: object) =>
  (await internal(name, "erase", what)).json()

/** The API receives the deliveries and does not answer, until someone releases it. */
function stuck() {
  const { promise, resolve } = Promise.withResolvers<void>()
  const said = { posts: 0, free: resolve }
  const real = api.handle.bind(api)
  api.handle = async (request) => {
    if (request.url.endsWith("/sync") && ++said.posts) await promise
    return real(request)
  }
  return said
}

/** Everything the door still remembered has expired. */
const forget = (name: string) =>
  inside(name, (sql) => {
    sql.exec("DELETE FROM used")
    sql.exec("DELETE FROM kicks")
  })

describe("the deadline", () => {
  test("takes the agent out by itself, and each renewal starts counting again", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await show(name, { ttlMs: 600_000 })
    await until(() => agentOf(ana), "agent")
    await hasten(name, 540_000)
    await show(name, { ttlMs: 600_000 })
    // Past the first deadline, and still before the second.
    await hasten(name, 540_000)
    await ring(name)
    expect(await peopleIn(name)).toContainEqual(agentOf(ana))
    await show(name, { ttlMs: 1_000 })
    await gone(ana)
  })

  test("belongs to each one: the shortest does not wait for the longest", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await show(name, { ttlMs: 600_000 })
    await show(name, { by: "user:bia", ttlMs: 600_000 })
    await until(() => agentsOf(ana).length === 2, "both")
    await show(name, { ttlMs: 1_000 })
    await show(name, { by: "user:bia", ttlMs: 600_000 })
    await ring(name)
    await until(() => agentsOf(ana).length === 1, "one left")
    expect(agentOf(ana)).toMatchObject({ by: "user:bia" })
  })

  test("of zero takes it out at once", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await show(name, { ttlMs: 600_000 })
    await until(() => agentOf(ana), "agent")
    // Someone who lost the permission can still leave.
    expect(await show(name, { ttlMs: 0, iat: 1_700_000_000_000 })).toEqual(OK)
    await gone(ana)
    expect(await show(name, { ttlMs: 0 })).toEqual(OK)
  })

  // With the short sweep, the alarm only waits for the last deliveries when the deadline passes.
  test.each([
    ["in the middle of the alarm", {}],
    ["at the end of it", { sweepMs: 500 }],
  ])("ends on time with the API stuck on a delivery, %s", async (_, change) => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await limit(name, change)
    const held = stuck()
    await show(name, { ttlMs: 600_000 })
    await until(() => agentOf(ana), "agent")
    ana.say("stuck")
    await until(() => held.posts, "in flight")
    // One second is left, more than that short sweep lasts.
    await hasten(name, 599_000)
    await gone(ana)
    expect((await info(name)).pending).toBe(1)
    held.free()
    await until(async () => (await info(name)).pending === 0, "delivered")
  })

  test("when long does not take the place of the delivery under way, if the room crashes", async () => {
    const name = wiki()
    const held = stuck()
    await agentWrites(name, "one")
    await until(() => held.posts, "in flight")
    await show(name, { ttlMs: 3_600_000 })
    const at = await until(() => alarmAt(name), "alarm")
    expect(at).toBeLessThanOrEqual(Date.now() + MINUTE)
    held.free()
  })
})

describe("a room that sleeps with an agent inside", () => {
  test("keeps it, and whoever is on the screen sees it leave at the deadline", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const presence = { status: "reading" }
    await show(name, { presence, ttlMs: 600_000, typing: "chat" })
    const face = await until(() => agentOf(ana), "agent")
    await sleep(name)
    expect(await peopleIn(name)).toContainEqual(face)
    await sleep(name)
    await show(name, { presence: { page: 1 }, ttlMs: 600_000 })
    const next = { ...face, state: { ...presence, page: 1 } }
    await until(() => Object.keys(agentOf(ana)?.state ?? {})[1], "renewed")
    expect(agentOf(ana)).toEqual(next)
    await sleep(name)
    expect(await peopleIn(name)).toContainEqual(next)
    await show(name, { ttlMs: 30_000 })
    const isSoon = async () =>
      ((await alarmAt(name)) ?? Infinity) <= Date.now() + 30_000
    await until(isSoon, "alarm")
    await hasten(name, 30_000)
    await sleep(name)
    expect(await runDurableObjectAlarm(stubOf(name))).toBe(true)
    await gone(ana)
    expect(ana.closed).toBeNull()
  })

  test("woken after the deadline, does not show it to whoever enters, and tells whoever saw it", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await show(name, { ttlMs: 600_000 })
    await until(() => agentOf(ana), "agent")
    await hasten(name, 600_000)
    await sleep(name)
    const bruno = await Peer.open(name, "user:bruno")
    expect(agentOf(bruno)).toBeUndefined()
    await ring(name)
    await gone(ana)
    const left = await inside(name, (sql) =>
      sql.exec("SELECT who FROM guests").toArray(),
    )
    expect(left).toEqual([])
  })
})

describe("a room with only an agent", () => {
  test("does not delete itself before the agent's deadline, nor live after it", async () => {
    const name = room()
    await show(name, { ttlMs: 600_000 })
    await ring(name)
    expect(await peopleIn(name)).toMatchObject([{ actor: AGENT }])
    const waits = ((await alarmAt(name)) ?? 0) - Date.now()
    expect(waits).toBeGreaterThan(9 * MINUTE)
    expect(waits).toBeLessThanOrEqual(10 * MINUTE)
    await hasten(name, 600_000)
    await ring(name)
    expect(await tablesOf(name)).toEqual([])
    await until(async () => (await alarmAt(name)) === null, "no alarm left")
    expect(await peopleIn(name)).toEqual([])
  })

  test("is gone soon after the API takes the agent out", async () => {
    const name = room()
    await show(name, { ttlMs: 3_600_000 })
    await ring(name)
    expect(((await alarmAt(name)) ?? 0) - Date.now()).toBeGreaterThan(MINUTE)
    await show(name, { ttlMs: 0 })
    await until(async () => !(await tablesOf(name)).length, "wiped")
  })

  test("does not count as use: the doc idle for a week goes away with the agent there", async () => {
    const name = wiki()
    await agentWrites(name, "one")
    await until(async () => (await info(name)).pending === 0, "delivered")
    await show(name, { ttlMs: 600_000 })
    await inside(name, (sql) => {
      const idle = "INSERT OR REPLACE INTO meta (k, v) VALUES ('idle', ?)"
      sql.exec(idle, Date.now() - 8 * 86_400_000)
      sql.exec("DELETE FROM ops")
    })
    await show(name, { ttlMs: 600_000, presence: { n: 1 } })
    await ring(name)
    expect(await peopleIn(name)).toMatchObject([{ state: { n: 1 } }])
    await hasten(name, 600_000)
    await until(async () => {
      await ring(name)
      return (await tablesOf(name)).length === 0
    }, "wiped")
  })
})

describe("someone who is kicked", () => {
  test.each([AGENT, "user:ana", "*"])(
    "%s takes the agent along, also with the room asleep",
    async (who) => {
      const name = room()
      const bruno = await Peer.open(name, "user:bruno")
      await show(name, { ttlMs: 600_000 })
      await show(name, { ttlMs: 600_000, actor: "agent:b", by: "user:bia" })
      await until(() => bruno.people.size === 3, "both")
      await sleep(name)
      await kick(name, who)
      const left = who === "*" ? [] : ["user:bruno", "agent:b"]
      const now = async () => (await peopleIn(name)).map((p) => p.actor)
      expect(await now()).toEqual(left)
      await sleep(name)
      expect(await now()).toEqual(left)
      const seen = () => [...bruno.people.values()].map((p) => p.actor)
      if (who !== "*")
        await until(() => seen().length === 2, "gone from the screen")
    },
  )

  test("an agent whose permission was read later stays, and an older one does not undo it", async () => {
    const name = room()
    const iat = Date.now()
    for (const ago of [1_000, 0, 500])
      await show(name, { iat: iat - ago, ttlMs: 600_000 })
    await kick(name, "user:ana", iat - 1)
    await kick(name, "session:ana")
    expect(await peopleIn(name)).toMatchObject([{ actor: AGENT }])
    await kick(name, "user:ana", iat)
    expect(await peopleIn(name)).toEqual([])
  })
})

describe("what is deleted", () => {
  test("the room takes the agents, even those with a newer permission", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await show(name, { ttlMs: 600_000 })
    await until(() => agentOf(ana), "agent")
    await erase(name, { at: Date.now() - 5_000 })
    expect((await ana.out()).reason).toBe("erased")
    expect(await peopleIn(name)).toEqual([])
    await sleep(name)
    expect(await peopleIn(name)).toEqual([])
    expect(await show(name, { iat: Date.now() })).toEqual(OK)
  })

  test("the doc does not: the agent is in the room, and not in the doc", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    await show(name, { ttlMs: 600_000 })
    await until(() => agentOf(ana), "agent")
    await erase(name, { block: DOC })
    await wait(100)
    expect(agentOf(ana)).toBeDefined()
  })

  test("a room that goes cold on request does not wait for the agent", async () => {
    const name = room()
    await show(name, { ttlMs: 600_000 })
    await forget(name)
    expect((await expire(name)).expired).toBe(true)
    expect(await tablesOf(name)).toEqual([])
    expect(await peopleIn(name)).toEqual([])
  })
})
