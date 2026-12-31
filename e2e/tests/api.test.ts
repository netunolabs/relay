import assert from "node:assert/strict"
import { once } from "node:events"
import { Agent, createServer, request, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { json } from "node:stream/consumers"
import { after, describe, mock, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { newKey } from "@netunolabs/relay-contract/keys"
import type { TurnLine } from "@netunolabs/relay-server"
import { Cast, type Turn } from "../src/api/agent.ts"
import { Api, type ApiOptions } from "../src/api/api.ts"
import { MemoryAccess } from "../src/api/memory-access.ts"
import { createMemoryStore } from "../src/api/memory-store.ts"
import { BucketMeter } from "../src/api/meter.ts"
import { Runs, type Work } from "../src/api/runs.ts"
import { askTicket } from "../src/api/tickets.ts"
import { Backstage } from "../src/backstage.ts"
import {
  AsRoom,
  hangUpAt,
  heard,
  said,
  WRITER,
} from "../src/scenarios/as-room.ts"
import { until } from "../src/watch.ts"

const { privateJwk: key } = await newKey("test")
const keys = {
  ...{ key, secret: "room", callbackSecret: "api" },
  adminSecret: "admin",
}
const open: (() => unknown)[] = []
after(() => Promise.all(open.map((close) => close())))

async function start(options: Partial<ApiOptions> = {}) {
  const relayUrl = options.relayUrl ?? "http://127.0.0.1:1"
  const api = await new Api({ ...keys, relayUrl, ...options }).listen()
  open.push(() => api.close())
  return new Backstage({ ...keys, url: api.url, relayUrl })
}

interface Heard {
  /** The end of the path, like `kick` or `history`. */
  action: string
  body: { at: number; [name: string]: unknown }
}

/** A relay that accepts everything, and keeps each request. */
async function relay(answers: Record<string, object> = {}) {
  const heard: Heard[] = []
  const server: Server = createServer(async (req, res) => {
    const body = (await json(req)) as Heard["body"]
    const action = req.url?.split("/").at(-1) ?? ""
    heard.push({ action, body })
    res.end(JSON.stringify(answers[action] ?? {}))
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  open.push(() => server.close())
  const { port } = server.address() as AddressInfo
  const last = () => heard.at(-1)?.body.at
  return { url: `http://127.0.0.1:${port}`, heard, answers, last }
}

describe("one connection serves many requests", () => {
  const LARGE = "x".repeat(1_000_000)

  /** The status of two requests on the same connection, as a proxy sends them. */
  async function twice(url: string, path: string, body: string) {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const ports = new Set<number | undefined>()
    const ask = async (method: string, path: string, body = "") => {
      const headers = { "content-length": body.length }
      const signal = AbortSignal.timeout(5_000)
      const req = request(url + path, { agent, method, headers, signal })
      req.end(body)
      const [res] = await once(req, "response")
      ports.add(req.socket?.localPort)
      res.resume()
      await once(res, "end")
      return res.statusCode
    }
    try {
      const all = [await ask("POST", path, body), await ask("GET", "/healthz")]
      assert.equal(ports.size, 1, "the connection dropped between the two")
      return all
    } finally {
      agent.destroy()
    }
  }

  test("also after an answer that did not read the body", async () => {
    const { url, faults } = await start()
    const sync = "/internal/relay/sync"
    assert.deepEqual(await twice(url, sync, LARGE), [401, 200])
    assert.deepEqual(await twice(url, "/nothing", LARGE), [404, 200])
    // This body is read until it goes over the limit, and the rest stays.
    assert.deepEqual(await twice(url, "/ticket", LARGE), [400, 200])
    await faults.set("*", { down: true })
    assert.deepEqual(await twice(url, sync, LARGE), [503, 200])
  })
})

describe("the metrics of a delivery", () => {
  test("each entry counts once, when it reaches the database", async () => {
    const backstage = await start({ meter: new BucketMeter() })
    const room = new AsRoom(backstage)
    const line = (seq: number) => said(seq, `${seq}`, { at: Date.now() })
    const read = () => backstage.metrics(0, Date.now() + 10_000)
    const [a, b, c] = [line(1), line(2), line(3)]
    await backstage.faults.set("sync", { lost: true })
    await assert.rejects(room.sync(a, b))
    await backstage.faults.clear()
    await room.sync(a, b)
    const { rows, batches, bytes, lagMs } = await read()
    assert.deepEqual([rows, batches, lagMs.doc.count], [2, 1, 2])
    await room.sync(b, c)
    const more = await read()
    assert.deepEqual([more.rows, more.batches], [3, 2])
    assert.equal(more.bytes, (bytes * 3) / 2)
  })
})

describe("a single clock, that of the database", () => {
  /** Each read moves it 1 ms, and it is far from the clock of this machine. */
  class Clock {
    private at = Date.now() - 4_000
    /** The time of the last change in effect. */
    changed = 0
    tick = () => ++this.at
    change = () => {
      this.changed = this.tick()
    }
  }

  test("the ticket has the time before the read, and the kick, the time after the change", async () => {
    const clock = new Clock()
    let readAt = 0
    class ClockAccess extends MemoryAccess {
      override now = async () => clock.tick()
      override async levelOf(who: string, room: string) {
        readAt = clock.tick()
        return super.levelOf(who, room)
      }
      override set = (...change: Parameters<MemoryAccess["set"]>) =>
        super.set(...change).then(clock.change)
      override signOut = (session: string) =>
        super.signOut(session).then(clock.change)
    }
    const { url: relayUrl, last } = await relay()
    const memory = createMemoryStore()
    const deleteRoom = (room: string) =>
      memory.deleteRoom(room).then(clock.change)
    const [access, store] = [new ClockAccess(), { ...memory, deleteRoom }]
    const backstage = await start({ relayUrl, access, store })
    const [room, person] = ["wiki:acme:1", "user:ana"]
    const session = await backstage.access.signIn(person)

    const { ticket } = await askTicket(backstage.url, { room, person, session })
    const [, claims = ""] = ticket.split(".")
    const { iat } = JSON.parse(Buffer.from(claims, "base64url").toString())
    assert.equal(Math.round(iat * 1_000), readAt - 1)

    const changes = [
      () => backstage.allow(person, room, "read"),
      () => backstage.signOut(session),
      () => backstage.erase(room),
    ]
    for (const change of changes) {
      await change()
      assert.equal(last(), clock.changed + 1)
    }
  })
})

describe("the API of a relay that keeps its own rooms", () => {
  const mode = "embedded"
  const message = (seq: number, text: string) => ({
    ...{ id: `m${seq}`, seq, actor: "user:ana", by: null, at: 1 },
    ...{ parts: [{ type: "text", text }], status: "done" },
  })

  test("keeps nothing, and refuses a room that asks it to", async () => {
    const room = new AsRoom(await start({ mode }))
    const all = [room.sync(said(1, "a")), room.snapshot(1), room.state()]
    const statuses = (await Promise.all(all)).map(({ status }) => status)
    assert.deepEqual(statuses, [409, 404, 409])
  })

  test("asks the relay for the conversation, up to the question", async () => {
    const history = { messages: [message(1, "one"), message(2, "two")] }
    const { url: relayUrl, heard: asked } = await relay({ history })
    const room = AsRoom.conversation(await start({ mode, relayUrl }))
    const messages = [message(3, "/heard")] as never
    const { parts } = await heard(await room.turn("", { messages }))
    assert.deepEqual(parts, [{ type: "text", text: "1,2,3" }])
    const [ask] = asked.filter(({ action }) => action === "history")
    assert.deepEqual(ask?.body, { conversation: "chat", before: 3, max: 200 })
  })

  test("ends a session by saying whose it is, not which rooms it is in", async () => {
    const { url: relayUrl, heard: asked } = await relay()
    const backstage = await start({ mode, relayUrl })
    const session = await backstage.access.signIn("user:ana")
    const before = Date.now()
    await backstage.signOut(session)
    const [{ body, action } = { action: "" }] = asked
    const { at, ...kick } = body ?? { at: 0 }
    assert.equal(action, "kick")
    assert.ok(before <= at && at <= Date.now())
    assert.deepEqual(kick, { who: [`session:${session}`], person: "user:ana" })
  })

  test("changes the agents of a conversation only in the relay", async () => {
    const { url: relayUrl, heard: asked } = await relay()
    const store = createMemoryStore()
    const saves = mock.method(store, "setConversationAgents")
    const backstage = await start({ mode, relayUrl, store })
    await backstage.setConversationAgents("wiki:acme:1", "chat", [WRITER])
    assert.deepEqual(asked[0]?.body, { conversation: "chat", agents: [WRITER] })
    assert.equal(saves.mock.callCount(), 0)
  })

  test("stops the agent when the room no longer wants the answer", async () => {
    const turn = "turn.1"
    const state = {
      seq: 1,
      messages: [],
      answering: [{ id: turn }] as object[],
    }
    const history = { messages: [] }
    const {
      url: relayUrl,
      heard: asked,
      answers,
    } = await relay({ state: {}, history })
    const backstage = await start({ mode, relayUrl })
    const room = AsRoom.conversation(backstage)
    const ended = () => backstage.agents.ended(WRITER)
    const questions = () => asked.filter(({ action }) => action === "state")
    await hangUpAt(await room.turn("/silence", { turn }), 2)
    // A relay that says nothing the API understands is not a room that gave up.
    await until(() => questions().length, "a question from the API")
    answers.state = state
    await until(() => questions().length > 2, "more questions from the API")
    assert.equal(await ended(), "")
    state.answering = []
    await until(async () => (await ended()) === "room", "the end of the agent")
  })
})

describe("an agent that takes dictation", () => {
  /** Starts to answer, and returns what it says. */
  function dictated(cast: Cast, signal = new AbortController().signal) {
    const parts = [{ type: "text", text: "/dictate" }]
    const turn = { agent: "agent:writer", by: "user:ana", signal }
    const messages = [{ parts }] as unknown as Turn["messages"]
    const asked = { ...turn, messages, questions: messages }
    const lines = cast.answer(asked)[Symbol.asyncIterator]()
    return async () => (await lines.next()).value
  }

  const patience = { timeout: 5_000 }
  test(
    "an answer that a room abandoned does not hear what is for the new one",
    patience,
    async () => {
      const cast = new Cast()
      const say = (word: string | null) => cast.say("agent:writer", word)
      const leave = new AbortController()
      const old = dictated(cast, leave.signal)()
      old.catch(() => {})
      say("early")
      const next = dictated(cast)
      const first = next()
      leave.abort()
      await assert.rejects(old)
      say("one")
      assert.deepEqual(await first, { type: "text", delta: "early" })
      assert.deepEqual(await next(), { type: "text", delta: "one" })
      say(null)
      assert.deepEqual(await next(), { type: "finish" })
    },
  )
})

describe("an agent that works for a conversation", () => {
  const turn = "turn.1"
  const erasures: [string, (b: Backstage, room: string) => Promise<unknown>][] =
    [
      ["the conversation", (b, room) => b.eraseConversation(room, "chat")],
      ["the whole room", (b, room) => b.erase(room)],
    ]
  for (const [what, erase] of erasures)
    test(`stops when someone deletes ${what}`, async () => {
      const { url: relayUrl } = await relay()
      const backstage = await start({ relayUrl })
      const [here, there] = [
        AsRoom.conversation(backstage),
        AsRoom.conversation(backstage),
      ]
      const ended = () => backstage.agents.ended(WRITER)
      await hangUpAt(await here.turn("/silence", { turn }), 2)
      await erase(backstage, there.room)
      assert.equal(await ended(), "")
      await erase(backstage, here.room)
      assert.equal(await ended(), "room")
    })

  test("answers a repeated request, even while the first is still starting", async () => {
    const store = createMemoryStore()
    const { getMessages } = store
    store.getMessages = async (...asked) => {
      await sleep(300)
      return getMessages(...asked)
    }
    const backstage = await start({ store })
    const room = AsRoom.conversation(backstage)
    await assert.rejects(room.turn("hi", { turn }, AbortSignal.timeout(100)))
    const { types } = await heard(await room.turn("hi", { turn }))
    assert.equal(types.at(-1), "finish")
    assert.equal(await backstage.agents.started(WRITER), 1)
  })
})

test("an agent that nobody hears stops, unless someone comes back in time", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  const runs = new Runs()
  const { signal } = new AbortController()
  let isStopped = false
  const work: Work = async function* (cut) {
    cut.addEventListener("abort", () => {
      isStopped = true
    })
    yield { type: "text", delta: "hi" }
    await once(cut, "abort")
  }
  /** Hears what was already said, and hangs up. */
  const hear = async (lines: AsyncIterable<TurnLine> | null) => {
    const heard: TurnLine[] = []
    for await (const line of lines ?? []) {
      heard.push(line)
      if (line.type === "mark" && line.cursor === "1") break
    }
    return heard
  }
  try {
    const place = { turn: "turn.1", room: "wiki:acme:1", conversation: "chat" }
    const said = await hear(runs.start(place, signal, work))
    assert.deepEqual(said, [
      { type: "mark", cursor: "0" },
      { type: "text", delta: "hi" },
      { type: "mark", cursor: "1" },
    ])
    mock.timers.tick(119_000)
    const back = runs.resume("turn.1", signal, "1")
    assert.deepEqual(await hear(back), [{ type: "mark", cursor: "1" }])
    for (const wrong of ["2", "-1", "0.5", "x"])
      assert.equal(runs.resume("turn.1", signal, wrong), null, wrong)
    mock.timers.tick(119_000)
    assert.equal(isStopped, false)
    mock.timers.tick(1_000)
    assert.equal(isStopped, true)
    assert.equal(runs.resume("turn.1", signal, "1"), null)
  } finally {
    mock.timers.reset()
  }
})
