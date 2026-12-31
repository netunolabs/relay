import { runDurableObjectAlarm } from "cloudflare:test"
import { Close } from "@netunolabs/relay-contract"
import { type Claims, verifyTicket } from "@netunolabs/relay-contract/ticket"
import { beforeEach, describe, expect, test } from "vitest"
import type { Badge } from "../src/room/door.ts"
import {
  abort,
  CHAT,
  callRelay,
  dial,
  env,
  expire,
  type FakeApi,
  info,
  inside,
  mockApi,
  Peer,
  refusal,
  room,
  stubOf,
  textPartsOf,
  ticket,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const DAY = 86_400_000
const REVOKED = { code: Close.kicked, reason: "revoked" }

const issued = (iat: number, extra: Partial<Claims> = {}) => ({
  iat,
  exp: iat + 60_000,
  ...extra,
})

/** How many connections the kick closed. */
async function kick(name: string, who: string | string[], at = Date.now()) {
  const body = { who: [who].flat(), rooms: [name], at }
  const res = await callRelay("kick", body)
  const { rooms, closed } = (await res.json()) as Record<string, number>
  expect([res.status, rooms]).toEqual([200, 1])
  return closed
}

const badges = (name: string) =>
  inside(name, (_, state) =>
    state
      .getWebSockets()
      .filter((ws) => ws.readyState === WebSocket.OPEN)
      .map((ws) => ws.deserializeAttachment() as Badge),
  )
const inRoom = async (name: string) =>
  (await badges(name)).map((b) => b.sub).sort()

const kicksOf = (name: string) =>
  inside(name, (sql) => {
    const born = "SELECT 1 FROM sqlite_master WHERE name = 'kicks'"
    if (!sql.exec(born).toArray().length) return null
    const rows = sql.exec<{ who: string; at: number }>("SELECT * FROM kicks")
    return Object.fromEntries(rows.toArray().map((r) => [r.who, r.at]))
  })

describe("the kick", () => {
  test("of a person closes all their connections, and only theirs", async () => {
    const name = room()
    const ana1 = await Peer.open(name, "user:ana")
    const ana2 = await Peer.open(name, "user:ana", { sid: "s2" })
    const bruno = await Peer.open(name, "user:bruno")
    const writer = await Peer.open(name, "agent:writer", { by: "user:bruno" })
    expect(await kick(name, "user:ana")).toBe(2)
    expect([await ana1.out(), await ana2.out()]).toEqual([REVOKED, REVOKED])
    expect([bruno.closed, writer.closed]).toEqual([null, null])
    expect(await inRoom(name)).toEqual(["agent:writer", "user:bruno"])
  })

  test("tells whoever stayed that someone left, and nobody else", async () => {
    const name = room()
    const [ana1, ana2, bruno] = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:bruno"),
    ]
    await until(
      () => bruno.people.size === 3 && ana1.people.size === 3,
      "all here",
    )
    const seen = ana1.frames.length
    await kick(name, "user:ana")
    await until(() => bruno.people.size === 1, "both left")
    expect([...bruno.people.keys()]).toEqual([bruno.me])
    expect(
      bruno.frames.filter(
        (f) => f.t === "people" && (f.gone as string[]).length,
      ),
    ).toMatchObject([{ gone: [ana1.me, ana2.me] }])
    expect([ana1.closed, ana1.frames.length]).toEqual([REVOKED, seen])
  })

  test("someone who entered without a session leaves by name, and not by a session", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana", { sid: undefined })
    expect(await kick(name, "session:s1")).toBe(0)
    expect(ana.closed).toBeNull()
    expect(await kick(name, "user:ana")).toBe(1)
    expect(await ana.out()).toEqual(REVOKED)
  })

  test("of a session spares the person's other session, and whoever has the same id", async () => {
    const name = room()
    const s1 = await Peer.open(name, "user:ana", { sid: "s1" })
    const s2 = await Peer.open(name, "user:ana", { sid: "s2" })
    const namesake = await Peer.open(name, "user:s1", { sid: "s3" })
    const [old1, old2] = [
      await ticket(name, "user:ana", { sid: "s1" }),
      await ticket(name, "user:ana", { sid: "s2" }),
    ]
    expect(await kick(name, "session:s1")).toBe(1)
    expect(await s1.out()).toEqual(REVOKED)
    expect([s2.closed, namesake.closed]).toEqual([null, null])
    expect(await refusal(name, old1)).toEqual(REVOKED)
    expect(await refusal(name, old2)).toBeNull()
    expect(await kick(name, "user:s2")).toBe(0)
    expect(await inRoom(name)).toEqual(["user:ana", "user:ana", "user:s1"])
  })

  test("by two names of the same connection counts only once", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const writer = await Peer.open(name, "agent:writer", { by: "user:ana" })
    expect(await kick(name, ["user:ana", "session:s1", "agent:writer"])).toBe(2)
    expect([await ana.out(), await writer.out()]).toEqual([REVOKED, REVOKED])
  })

  test("of a person closes the agent they answer for, and only that one", async () => {
    const name = room()
    const hers = await Peer.open(name, "agent:writer", { by: "user:ana" })
    const his = await Peer.open(name, "agent:writer", { by: "user:bruno" })
    const old = await ticket(name, "agent:reviewer", { by: "user:ana" })
    expect(await kick(name, "user:ana")).toBe(1)
    expect([await hers.out(), his.closed]).toEqual([REVOKED, null])
    expect(await refusal(name, old)).toEqual(REVOKED)
    expect(await inRoom(name)).toEqual(["agent:writer"])
  })

  test("of an agent closes it on anyone's behalf, and spares whoever is behind it", async () => {
    const name = room()
    const hers = await Peer.open(name, "agent:writer", { by: "user:ana" })
    const his = await Peer.open(name, "agent:writer", { by: "user:bruno" })
    const ana = await Peer.open(name, "user:ana")
    const other = await Peer.open(name, "agent:reviewer", { by: "user:ana" })
    expect(await kick(name, "agent:writer")).toBe(2)
    expect([await hers.out(), await his.out()]).toEqual([REVOKED, REVOKED])
    expect([ana.closed, other.closed]).toEqual([null, null])
    expect(await inRoom(name)).toEqual(["agent:reviewer", "user:ana"])
  })

  test("of everyone empties the room and does not lock the door", async () => {
    const name = room()
    const all = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:bruno"),
      await Peer.open(name, "agent:writer"),
    ]
    const old = await ticket(name, "user:carla")
    const at = Date.now()
    expect(await kick(name, ["*", "user:ana", "session:s1"], at)).toBe(3)
    expect(await Promise.all(all.map((p) => p.out()))).toEqual(
      Array(3).fill(REVOKED),
    )
    expect(await refusal(name, old)).toEqual(REVOKED)
    expect(await inRoom(name)).toEqual([])
    const fresh = await ticket(name, "user:carla", issued(at + 1))
    expect(await refusal(name, fresh)).toBeNull()
  })

  test("only applies in the rooms of the list", async () => {
    const [here, there] = [room(), room()]
    const [a, b] = [
      await Peer.open(here, "user:ana"),
      await Peer.open(there, "user:ana"),
    ]
    const old = await ticket(there, "user:ana")
    expect(await kick(here, "user:ana")).toBe(1)
    expect(await a.out()).toEqual(REVOKED)
    expect(await refusal(there, old)).toBeNull()
    expect(b.closed).toBeNull()
  })
})

describe("the time of the kick", () => {
  test("reaches whoever entered in the same millisecond, and not whoever entered in the next", async () => {
    const name = room()
    const at = Date.now()
    const tie = await Peer.open(name, "user:ana", issued(at))
    const after = await Peer.open(name, "user:ana", issued(at + 1))
    const [old, fresh] = [
      await ticket(name, "user:ana", issued(at)),
      await ticket(name, "user:ana", issued(at + 1)),
    ]
    expect(await kick(name, "user:ana", at)).toBe(1)
    expect([await tie.out(), after.closed]).toEqual([REVOKED, null])
    expect(await refusal(name, old)).toEqual(REVOKED)
    expect(await refusal(name, fresh)).toBeNull()
    expect(await inRoom(name)).toEqual(["user:ana", "user:ana"])
  })

  test("repeated or late does not drop whoever came back, nor reopen the door for the old ticket", async () => {
    const name = room()
    const at = Date.now()
    const first = await Peer.open(name, "user:ana", issued(at))
    const old = await ticket(name, "user:ana", issued(at))
    expect(await kick(name, "user:ana", at)).toBe(1)
    await first.out()
    const back = await Peer.open(name, "user:ana", issued(at + 1))
    for (const again of [at, at, at - 20_000])
      expect(await kick(name, "user:ana", again)).toBe(0)
    expect(await refusal(name, old)).toEqual(REVOKED)
    expect(back.closed).toBeNull()
    expect(await kicksOf(name)).toEqual({ "user:ana": at })
    expect(await inRoom(name)).toEqual(["user:ana"])
  })

  test("goes through the ticket's JWT without losing or gaining a millisecond", async () => {
    const start = Date.now()
    for (let iat = start - 200; iat < start; iat++) {
      const token = await ticket("test:1", "user:ana", issued(iat))
      const seen = await verifyTicket(
        token,
        env.TICKET_PUBLIC_KEYS,
        env.PUBLIC_URL,
      )
      expect(seen).toMatchObject(issued(iat))
    }
  })
})

describe("the memory of the kick", () => {
  test("exists before the room does, and survives a crash and the sweep", async () => {
    const name = room()
    const at = Date.now()
    const old = () => ticket(name, "user:ana", issued(at))
    expect(await kick(name, "user:ana", at)).toBe(0)
    expect(await refusal(name, await old())).toEqual(REVOKED)
    await abort(name)
    expect(await refusal(name, await old())).toEqual(REVOKED)
    await runDurableObjectAlarm(stubOf(name))
    expect(await refusal(name, await old())).toEqual(REVOKED)
    expect(await inRoom(name)).toEqual([])
    expect(
      await refusal(name, await ticket(name, "user:ana", issued(at + 1))),
    ).toBeNull()
    expect(
      await refusal(name, await ticket(name, "user:bruno", issued(at))),
    ).toBeNull()
  })

  test("works even with the API down", async () => {
    const name = room()
    const old = await ticket(name, "user:eve")
    api.state = "down"
    expect(await kick(name, "user:eve")).toBe(0)
    api.state = "ok"
    expect(await refusal(name, old)).toEqual(REVOKED)
  })

  test("does not build a cold room only to kick, and is gone when the deadline passes", async () => {
    const name = room()
    await kick(name, "user:eve", Date.now() - 130_000)
    expect((await info(name)).loaded).toBe(false)
    expect(await runDurableObjectAlarm(stubOf(name))).toBe(true)
    expect(await kicksOf(name)).toBeNull()
  })

  test("holds a room that should already have gone cold", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.ws.close(1000)
    await until(async () => !(await inRoom(name)).length, "empty")
    const old = await ticket(name, "user:eve")
    await kick(name, "user:eve")
    const cool = async () => {
      await inside(name, (sql) => {
        const idle = "INSERT OR REPLACE INTO meta (k, v) VALUES ('idle', ?)"
        sql.exec(idle, Date.now() - 8 * DAY)
        sql.exec("DELETE FROM used")
      })
      await runDurableObjectAlarm(stubOf(name))
      return kicksOf(name)
    }
    expect(await cool()).toHaveProperty(["user:eve"])
    expect(await expire(name)).toEqual({ expired: false, pending: 0 })
    expect(await refusal(name, old)).toEqual(REVOKED)
    await inside(name, (sql) => sql.exec("DELETE FROM kicks").toArray())
    expect(await cool()).toBeNull()
  })
})

describe("someone who ignores the close", () => {
  test("does not speak, does not show up and does not get the badge back after a kick", async () => {
    const name = room()
    const bruno = await Peer.open(name, "user:bruno")
    const token = await ticket(name, "user:eve")
    const eve = await dial(name, token, undefined, `?conversation=${CHAT}`)
    const { promise: closed, resolve } = Promise.withResolvers<number>()
    eve.addEventListener("close", (e) => resolve(e.code))
    eve.accept({ allowHalfOpen: true })
    await until(() => bruno.people.size === 2, "eve in")
    expect(await kick(name, "user:eve")).toBe(1)
    expect(await closed).toBe(Close.kicked)
    eve.send(JSON.stringify({ t: "here", state: { cursor: 1 } }))
    const parts = textPartsOf("later")
    eve.send(JSON.stringify({ t: "post", conversation: CHAT, id: "k", parts }))
    await wait(200)
    expect([bruno.texts, api.log(name)]).toEqual([[], []])
    expect([...bruno.people.keys()]).toEqual([bruno.me])
    const left = await inside(name, (_, state) =>
      state
        .getWebSockets("user:eve")
        .map((ws) => Object.keys(ws.deserializeAttachment())),
    )
    expect(left).toEqual([["gone", "id"]])
  })
})
