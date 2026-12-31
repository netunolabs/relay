import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { Close, type SyncBatch } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { Tab } from "./conversation-peer.ts"
import {
  CHAT_BLOCK,
  type FakeApi,
  inConversation,
  info,
  kick,
  mockApi,
  Peer,
  room,
  sayAs,
  stubOf,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const SHUT = { t: "shut", block: CHAT_BLOCK, code: "unavailable" }

/**
 * Swaps the answer with the state of this room, and counts how many times the room asked for it.
 */
function onState(name: string, reply: (real: Response) => unknown) {
  const real = api.handle.bind(api)
  const seen = { asked: 0 }
  const path = `/rooms/${encodeURIComponent(name)}/state`
  api.handle = async (request) => {
    const answer = await real(request)
    if (!new URL(request.url).pathname.endsWith(path)) return answer
    seen.asked++
    return (await reply(answer)) as Response
  }
  return seen
}

function holdState(name: string) {
  const { promise, resolve } = Promise.withResolvers<void>()
  const seen = onState(name, async (answer) => {
    await promise
    return answer
  })
  return {
    release: resolve,
    arrived: () => until(() => seen.asked, "loading"),
    seen,
  }
}

const shutOf = (tab: Tab, count = 1) =>
  until(() => tab.of("shut")[count - 1], `shut ${count}`)

/** Asks for the conversation, on the connection that is already open. */
const ask = (tab: Tab) => tab.send({ t: "open", block: CHAT_BLOCK })

/** Someone arrived while the conversation was loading. */
const isShared = (name: string) =>
  inConversation(name, (o) => Reflect.get(o, "isShared") === true)

const missing = () => Response.json({ code: "not_found" }, { status: 404 })

/** A tab that entered a room whose conversation did not open. */
async function shutOut(name: string) {
  const tab = await Tab.open(name, "user:ana")
  ask(tab)
  expect(await shutOf(tab)).toEqual(SHUT)
  return tab
}

describe("with the state still loading", () => {
  test("the kick takes out whoever waited for the conversation, and only that person", async () => {
    const name = room()
    const state = holdState(name)
    const eve = Peer.open(name, "user:eve")
    await state.arrived()
    const bruno = Peer.open(name, "user:bruno")
    await until(async () => (await info(name)).connections === 2, "both in")
    expect(await (await kick(name, "user:eve")).json()).toMatchObject({
      closed: 1,
    })
    state.release()
    expect((await eve).closed).toMatchObject({ code: Close.kicked })
    expect((await eve).frames.map((f) => f.t)).not.toContain("conversation")
    expect((await bruno).closed).toBeNull()
    expect(await info(name)).toMatchObject({ connections: 1, members: 1 })
    expect(state.seen.asked).toBe(1)
  })

  test("the alarm does not go into a loop", async () => {
    const name = room()
    await (await kick(name, "user:eve", Date.now() - 130_000)).text()
    let alarms = 0
    await runInDurableObject(stubOf(name), (o: DurableObject) => {
      const real = o.alarm?.bind(o)
      o.alarm = async (i) => {
        alarms++
        await real?.(i)
      }
    })
    const state = holdState(name)
    const opening = Peer.open(name, "user:ana")
    await state.arrived()
    await runDurableObjectAlarm(stubOf(name))
    await wait(1_000)
    state.release()
    expect((await opening).closed).toBeNull()
    expect(alarms).toBeGreaterThan(0)
    expect(alarms).toBeLessThan(5)
  })
})

test("from a snapshot without entries after it, the room continues the numbering", async () => {
  const name = room()
  const snapshot = { upto: 3, data: "", editor: 0 }
  const cold = { last: 3, snapshot, entries: [], clients: [] }
  onState(name, () => Response.json(cold))
  const sent: SyncBatch[] = []
  const real = api.handle.bind(api)
  api.handle = async (request) => {
    if (!request.url.endsWith("/sync")) return real(request)
    const batch = (await request.json()) as SyncBatch
    sent.push(batch)
    return Response.json({ outcome: "stored", last: batch.to })
  }
  const ana = await Peer.open(name, "user:ana")
  ana.say("x")
  await until(() => sent.length, "delivered")
  expect(sent).toMatchObject([{ from: 4, to: 4 }])
})

describe("without the whole state", () => {
  test("with the API down the conversation does not open empty, and opens on the same connection when it is back", async () => {
    const name = room()
    api.state = "down"
    const ana = await shutOut(name)
    const call = await sayAs(name, "x")
    expect([call.status, await call.json()]).toEqual([
      503,
      { code: "unavailable" },
    ])
    expect(await info(name)).toMatchObject({
      ...{ loaded: false, members: 0, seq: 0, connections: 1 },
    })
    api.state = "ok"
    await wait(1_100)
    ask(ana)
    const opened = await until(() => ana.of("conversation")[0], "open")
    expect(opened).toMatchObject({ messages: [], answering: [] })
    expect(ana.closed).toBeNull()
  })

  test("what failed is held for 1 s: whoever insists hears at once, without another request to the API", async () => {
    const name = room()
    api.state = "down"
    const before = Date.now()
    const ana = await shutOut(name)
    const failure = await inConversation(
      name,
      (o) => Reflect.get(o, "failure") as { until: number },
    )
    expect(failure.until).toBeGreaterThanOrEqual(before + 1_000)
    expect(failure.until).toBeLessThanOrEqual(Date.now() + 1_000)
    failure.until += 60_000
    api.state = "ok"
    for (const count of [2, 3, 4]) {
      ask(ana)
      expect(await shutOf(ana, count)).toEqual(SHUT)
    }
    const { status } = await sayAs(name, "x")
    expect(status).toBe(503)
    expect(api.asked.filter((a) => a.room === name)).toHaveLength(1)
    failure.until = 0
    ask(ana)
    await until(() => ana.of("conversation").length, "open")
    expect(api.asked.filter((a) => a.room === name)).toHaveLength(2)
  })

  test.each([
    "",
    "<html>",
    "null",
    "{}",
    '{"last":1}',
    '{"last":"1","entries":[],"clients":[]}',
    '{"last":-1,"entries":[],"clients":[]}',
    '{"last":0,"entries":{},"clients":[]}',
    '{"last":0,"entries":[]}',
    '{"last":1,"entries":[null],"clients":[]}',
    '{"last":1,"entries":[{"seq":1}],"clients":[]}',
    '{"last":0,"entries":[],"clients":[],"ids":[["a",1]]}',
  ])(
    "with 200 and the body %j the conversation does not open either",
    async (body) => {
      const name = room()
      onState(name, () => new Response(body))
      const ana = await shutOut(name)
      expect(await info(name)).toMatchObject({ loaded: false, connections: 1 })
      expect(ana.closed).toBeNull()
    },
  )

  test("the conversation created right after someone asked for it opens for the others at once", async () => {
    const name = room()
    let exists = false
    onState(name, (real) => (exists ? real : missing()))
    const ana = await Tab.open(name, "user:ana")
    ask(ana)
    expect(await shutOf(ana)).toEqual({ ...SHUT, code: "not_found" })
    exists = true
    const bia = await Tab.open(name, "user:bia")
    ask(bia)
    await until(() => bia.of("conversation").length, "open")
    const call = await sayAs(name, "the first")
    expect([call.status, await call.json()]).toEqual([200, { seq: 1 }])
  })

  test("also for whoever arrives with the earlier request still in flight, and it is repeated only once", async () => {
    const name = room()
    const gate = Promise.withResolvers<void>()
    let asked = 0
    onState(name, async (real) => {
      if (asked++) return real
      await gate.promise
      return missing()
    })
    const ana = await Tab.open(name, "user:ana")
    ask(ana)
    await until(() => asked, "asked")
    const call = sayAs(name, "the first")
    await until(() => isShared(name), "both waiting")
    gate.resolve()
    expect(await (await call).json()).toEqual({ seq: 1 })
    await until(() => ana.of("conversation").length, "open")

    const never = room()
    asked = 0
    const held = Promise.withResolvers<void>()
    onState(never, async () => {
      asked++
      await held.promise
      return missing()
    })
    const both = [
      await Tab.open(never, "user:ana"),
      await Tab.open(never, "user:bia"),
    ]
    for (const tab of both) ask(tab)
    await until(() => asked, "asked")
    await until(() => isShared(never), "both waiting")
    held.resolve()
    for (const tab of both)
      expect(await shutOf(tab)).toEqual({ ...SHUT, code: "not_found" })
    expect(asked).toBe(2)
  })

  test("only a 404 with the code says that it does not exist: any other is a failure, and insisting is worth it", async () => {
    const missing = JSON.stringify({ code: "not_found" })
    const replies: [status: number, body: string, code: string][] = [
      [404, missing, "not_found"],
      [404, "not found", "unavailable"],
      [404, "", "unavailable"],
      [404, '{"error":"not_found"}', "unavailable"],
      [404, '"not_found"', "unavailable"],
      [404, "null", "unavailable"],
      [500, missing, "unavailable"],
      [200, missing, "unavailable"],
    ]
    for (const [status, body, code] of replies) {
      const name = room()
      onState(name, () => new Response(body, { status }))
      const ana = await Tab.open(name, "user:ana")
      ask(ana)
      expect(await shutOf(ana)).toEqual({ ...SHUT, code })
      expect(ana.closed).toBeNull()
      const call = await sayAs(name, "x")
      expect([call.status, await call.json()]).toEqual([
        code === "not_found" ? 404 : 503,
        { code },
      ])
    }
  })
})
