import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { Close, KICK_HOLD_MS, type SyncBatch } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  CHAT,
  CHAT_BLOCK,
  dial,
  expire,
  type FakeApi,
  info,
  inside,
  internal,
  kick,
  mockApi,
  Peer,
  refusal,
  room,
  sayAs,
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

/** What is left: the tables empty, and in `meta` only the name and the versions. */
const ERASED = {
  ...{ meta: 6, guests: 0, blocks: 0, log: 0, messages: 0, turns: 0 },
  ...{ clients: 0, snapshot: 0, ops: 0, calls: 0 },
}

const REVOKED = { code: Close.kicked, reason: "revoked" }

const rowsLeft = (name: string) =>
  inside(name, (sql) => {
    const all = "SELECT name FROM sqlite_master WHERE type = 'table'"
    const names = sql.exec<{ name: string }>(all).toArray()
    const count = (t: string) =>
      sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${t}`).one().n
    return Object.fromEntries(
      names.flatMap(({ name: t }) =>
        /^(_cf|sqlite)/.test(t) ? [] : [[t, count(t)]],
      ),
    )
  })

const kicks = (name: string) =>
  inside(name, (sql) => sql.exec("SELECT who, at FROM kicks").toArray())
const alarmAt = (name: string) =>
  inside(name, (_, state) => state.storage.getAlarm())

async function erase(name: string, at = Date.now()) {
  const res = await internal(name, "erase", { at })
  return { status: res.status, ...((await res.json()) as { closed: number }) }
}

/** The API has already done its work, and this room still waits for the answer. */
function hold(name: string, part: "/state" | "/sync") {
  const real = api.handle.bind(api)
  const { promise, resolve } = Promise.withResolvers<void>()
  const held = { arrived: 0, release: resolve }
  const id = name.slice(name.indexOf(":") + 1)
  api.handle = async (request) => {
    const sent = request.url + (await request.clone().text())
    const answer = await real(request)
    const { pathname } = new URL(request.url)
    if (!pathname.endsWith(part) || !sent.includes(id)) return answer
    held.arrived++
    await promise
    return answer
  }
  return held
}

async function writer(name: string, text: string, actor = "user:ana") {
  const peer = await Peer.open(name, actor)
  peer.say(text)
  await peer.heard(text)
  return peer
}

async function cooled(name: string, text: string) {
  const ana = await writer(name, text)
  ana.ws.close(1000)
  await until(async () => (await expire(name)).expired, "expired")
  expect(await rowsLeft(name)).toEqual({})
}

const DOORS: [string, (name: string) => Promise<unknown>][] = [
  ["a request from the API", erase],
  [
    "a sync answered with gone from the room",
    (name) => {
      // An API that does not find the room in the sync also has no state to give to whoever reopens
      // it.
      api.state = "down"
      api.answer = () =>
        Response.json({ outcome: "gone", at: Date.now(), room: true })
      return until(async () => {
        await expire(name)
        return !(await info(name)).loaded
      }, "gone")
    },
  ],
]

describe("deleting with the state still loading", () => {
  test("does not let the content come back when the answer arrives", async () => {
    const name = room()
    await cooled(name, "secret")
    await kick(name, "user:nobody")
    const state = hold(name, "/state")
    const eve = Peer.open(name, "user:eve")
    await until(() => state.arrived, "loading")
    expect(await erase(name)).toEqual({ status: 200, closed: 1 })
    state.release()
    expect((await eve).closed).toEqual(REVOKED)
    await wait(50)
    expect((await eve).lines).toEqual([])
    expect(await rowsLeft(name)).toMatchObject(ERASED)
    expect(await info(name)).toMatchObject({ connections: 0, blocks: {} })
  })

  test("on the first load answers 200, and the content does not get in", async () => {
    const name = room()
    await cooled(name, "secret")
    const state = hold(name, "/state")
    const eve = Peer.open(name, "user:eve")
    await until(() => state.arrived, "loading")
    const { status } = await erase(name)
    state.release()
    expect((await eve).closed).toEqual(REVOKED)
    await wait(50)
    expect([status, await rowsLeft(name)]).toMatchObject([200, ERASED])
  })
})

describe("deleting a room", () => {
  test("that nobody opened", async () => {
    const name = room()
    expect(await erase(name)).toEqual({ status: 200, closed: 0 })
    expect((await info(name)).loaded).toBe(false)
  })

  test.each(DOORS)(
    "takes what was not delivered, closes everyone and refuses the old tickets (%s)",
    async (_, open) => {
      const name = room()
      api.sync = "down"
      const old = [
        await ticket(name, "user:bruno"),
        await ticket(name, "agent:writer"),
      ]
      const people = [
        await writer(name, "secret"),
        await Peer.open(name, "user:eve", { level: "read" }),
        await Peer.open(name, "agent:writer"),
      ]
      expect(await info(name)).toMatchObject({ seq: 1, acked: 0 })
      await open(name)
      const codes = await Promise.all(people.map((p) => p.out()))
      expect(codes.map((c) => c.code)).toEqual(Array(3).fill(Close.kicked))
      expect(await rowsLeft(name)).toMatchObject(ERASED)
      api.state = "ok"
      for (const token of old)
        expect(await refusal(name, token)).toMatchObject({ code: Close.kicked })
      expect(api.log(name)).toEqual([])
    },
  )

  test("keeps only the memory of the door, which is gone when the deadline passes", async () => {
    const name = room()
    await writer(name, "secret")
    const at = Date.now()
    await erase(name, at)
    await until(
      async () => ((await alarmAt(name)) ?? 0) >= at + KICK_HOLD_MS,
      "alarm at the end of the hold",
    )
    await runDurableObjectAlarm(stubOf(name))
    expect(await rowsLeft(name)).toEqual({ ...ERASED, kicks: 1, used: 1 })
    await inside(name, (sql) => {
      const past = KICK_HOLD_MS + 1_000
      sql.exec("UPDATE kicks SET at = at - ?", past)
      sql.exec("UPDATE used SET until = until - ?", past)
    })
    await runDurableObjectAlarm(stubOf(name))
    expect(await rowsLeft(name)).toEqual({})
    await until(async () => (await alarmAt(name)) === null, "no alarm left")
  })

  test("right after an entry, does not leave an alarm behind", async () => {
    const name = room()
    const ana = await writer(name, "x")
    const [asked, left] = await runInDurableObject(
      stubOf(name),
      async (o: DurableObject, { storage }) => {
        const setAlarm = vi.spyOn(storage, "setAlarm")
        const room = o as unknown as {
          wakeIn(ms: number): void
          wipe(): Promise<void>
        }
        room.wakeIn(0)
        await room.wipe()
        await wait(20)
        return [setAlarm.mock.calls.length, await storage.getAlarm()]
      },
    )
    expect([asked, left]).toEqual([0, null])
    ana.ws.close(1000)
  })

  test("twice, one after the other or together, is the same", async () => {
    const name = room()
    const ana = await writer(name, "secret")
    const at = Date.now()
    expect(await erase(name, at)).toEqual({ status: 200, closed: 1 })
    expect(await erase(name, at)).toEqual({ status: 200, closed: 0 })
    const both = await Promise.all([erase(name, at), erase(name, at)])
    expect(both.map((b) => b.status)).toEqual([200, 200])
    await ana.out()
    expect(await rowsLeft(name)).toMatchObject(ERASED)
    expect(await kicks(name)).toEqual([{ who: "*", at }])
  })

  test("a late delete does not lower the time of the kick", async () => {
    const name = room()
    await writer(name, "x")
    const at = Date.now()
    await erase(name, at)
    await erase(name, at - 30_000)
    expect(await kicks(name)).toEqual([{ who: "*", at }])
  })

  test("a late delete does not forget whoever left after it, nor the ticket already spent", async () => {
    const name = room()
    const now = Date.now()
    const eve = await ticket(name, "user:eve", { iat: now - 2_000 })
    const spent = await ticket(name, "user:ana", { iat: now - 1_000 })
    expect(await refusal(name, spent)).toBeNull()
    await kick(name, "user:eve", now)
    await erase(name, now - 5_000)
    api.fill(name, CHAT_BLOCK, [])
    expect(await refusal(name, eve)).toEqual({
      code: Close.kicked,
      reason: "revoked",
    })
    expect(await refusal(name, spent)).toMatchObject({ code: Close.bad_ticket })
    const ana = await Peer.open(name, "user:ana", { iat: now - 1_000 })
    expect(ana.closed).toBeNull()
  })

  test("also takes out whoever entered with a newer time, even if they ignore the close", async () => {
    const name = room()
    await writer(name, "secret")
    const token = await ticket(name, "user:eve")
    const ws = await dial(name, token, undefined, `?conversation=${CHAT}`)
    const closed = new Promise<string>((done) => {
      ws.addEventListener("close", (c) => done(`${c.code} ${c.reason}`))
    })
    ws.accept({ allowHalfOpen: true })
    expect(await erase(name, Date.now() - 5_000)).toEqual({
      status: 200,
      closed: 2,
    })
    expect(await closed).toBe(`${Close.kicked} erased`)
    const parts = textPartsOf("back")
    ws.send(JSON.stringify({ t: "post", conversation: CHAT, id: "1", parts }))
    await wait(100)
    expect([await rowsLeft(name), await info(name)]).toMatchObject([
      ERASED,
      { connections: 0, seq: 0 },
    ])
  })

  test("does not count for the agent the permission read before it", async () => {
    const name = room()
    const iat = Date.now() - 1_000
    await erase(name)
    const res = await sayAs(name, "x", { iat })
    expect([res.status, await res.json()]).toEqual([403, { code: "revoked" }])
  })
})

describe("a room that is gone while the alarm delivers", () => {
  test.each<[string, (name: string) => Promise<unknown>]>([
    ["deleted by the API", erase],
    ["cold", expire],
  ])("%s, does not fail when the alarm's delivery ends", async (_, end) => {
    const name = room()
    const error = vi.spyOn(console, "error")
    const sync = hold(name, "/sync")
    const ana = await writer(name, "one")
    await until(() => sync.arrived, "sync in flight")
    ana.ws.close(1000)
    await until(async () => !(await info(name)).connections, "empty")
    const ending = end(name)
    await wait(50)
    sync.release()
    await ending
    await wait(50)
    const said = error.mock.calls.filter(([text]) => `${text}`.includes(name))
    expect(said).toEqual([])
  })
})

describe("a room created again after being deleted", () => {
  test("does not feel the late answer of a sync from the old one", async () => {
    const name = room()
    const sync = hold(name, "/sync")
    await writer(name, "one")
    await until(() => sync.arrived, "sync in flight")
    await erase(name)
    api.fill(name, CHAT_BLOCK, [])
    await wait(5)
    const bruno = await writer(name, "hi", "user:bruno")
    expect(await info(name)).toMatchObject({ loaded: true, seq: 1, acked: 0 })
    sync.release()
    await until(async () => (await info(name)).acked === 1, "delivered")
    expect(api.log(name).map((e) => [e.seq, e.actor])).toEqual([
      [1, "user:bruno"],
    ])
    expect([(await info(name)).stopped, bruno.texts]).toEqual([null, ["hi"]])
  })

  test("nor its late failure", async () => {
    const name = room()
    const real = api.handle.bind(api)
    const { promise, reject } = Promise.withResolvers<Response>()
    let posts = 0
    api.handle = async (request) => {
      if (!request.url.endsWith("/sync")) return real(request)
      const batch = (await request.clone().json()) as SyncBatch
      return batch.room === name && !posts++ ? promise : real(request)
    }
    await writer(name, "one")
    await until(() => posts, "sync in flight")
    await erase(name)
    await wait(5)
    await writer(name, "hi", "user:bruno")
    reject(new Error("network"))
    await until(async () => (await info(name)).acked === 1, "delivered")
    // A failure that counted would leave the row, even after the delivery works.
    const waits = "SELECT v FROM meta WHERE k LIKE '%retry'"
    expect(await inside(name, (sql) => sql.exec(waits).toArray())).toEqual([])
    expect((await info(name)).stopped).toBeNull()
    expect(api.texts(name)).toEqual(["hi"])
  })
})
