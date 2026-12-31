import { evictDurableObject } from "cloudflare:test"
import {
  Close,
  type LogEntry,
  MAX_ANSWER_CHARS,
  MAX_POST_CHARS,
  type Message,
  type Part,
  toBase64,
} from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  AGENT,
  Agents,
  ConversationTab,
  rows,
  savedOf,
  stateOf,
  text,
  textOf,
} from "./conversation-peer.ts"
import {
  abort,
  CHAT,
  expire,
  type FakeApi,
  info,
  infoOf,
  inside,
  internal,
  limit,
  mockApi,
  sayAs,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})

const ANA = "user:ana"
const BRUNO = "user:bruno"

/** How many characters the text still needs for the parts to have exactly this size. */
const sized = (chars: number) =>
  text("x".repeat(chars - JSON.stringify(text("")).length))

describe("the messages", () => {
  test("reach everyone in the same order and with the same numbers, and go to the API", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const bruno = await ConversationTab.open(name, BRUNO)
    for (let i = 0; i < 10; i++) {
      ana.post(`a${i}`, `a${i}`)
      bruno.post(`b${i}`, `b${i}`)
    }
    await until(() => ana.list.length === 20 && bruno.list.length === 20, "all")
    expect(ana.list).toEqual(bruno.list)
    const seqs = Array.from({ length: 20 }, (_, i) => i + 1)
    expect(ana.list.map((m) => m.seq)).toEqual(seqs)
    expect(ana.list.find((m) => m.id === "b3")).toMatchObject({
      actor: BRUNO,
      by: null,
      status: "done",
      parts: text("b3"),
    })
    await until(() => api.log(name).length === 20, "delivered")
    expect(api.log(name).map((e) => savedOf(e).id)).toEqual(
      ana.list.map((m) => m.id),
    )
  })

  test("carry blocks that the relay does not understand, without what Postgres refuses", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const data = { url: "a\0b", tags: ["\ud800", { "k\0": 1 }], n: null }
    ana.post([
      { type: "text", text: "look\0 \udc00" },
      { type: "data", id: "f1", name: "file", data },
    ])
    const [sent] = await until(
      () => (ana.list.length ? ana.list : null),
      "shown",
    )
    const clean: Part[] = [
      { type: "text", text: "look \ufffd" },
      {
        type: "data",
        id: "f1",
        name: "file",
        data: { url: "ab", tags: ["\ufffd", { k: 1 }], n: null },
      },
    ]
    expect(sent?.parts).toEqual(clean)
    await until(() => api.log(name).length === 1, "delivered")
    expect(savedOf(api.log(name)[0]).parts).toEqual(clean)
  })

  test("with the same id get in only once, forever", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.post("hi", "old")
    expect(await ana.posted("old")).toBe(1)
    for (let i = 0; i < 260; i++) ana.post(`${i}`)
    await until(async () => (await info(name)).seq === 261, "many later")
    await abort(name)
    const again = await ConversationTab.open(name, ANA)
    expect(again.messages.has("old")).toBe(false)
    again.post("hi", "old")
    expect(await again.posted("old")).toBe(1)
    again.ask("hi", "old")
    await wait(50)
    expect([(await info(name)).seq, agents.speeches]).toEqual([261, []])
  })

  test("a write that fails midway leaves no gap, and the same message gets in later", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const bruno = await ConversationTab.open(name, BRUNO)
    ana.post("first")
    await until(() => bruno.list.length === 1, "before")
    await inside(name, (sql) =>
      sql.exec(
        "CREATE TRIGGER broken BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'disk'); END",
      ),
    )
    ana.ask("lost", "p")
    const failed = { code: Close.unavailable, reason: "room failed" }
    expect(await ana.out()).toEqual(failed)
    const said = errors.mock.calls.flat().filter((l) => l.includes(name))
    expect(said.map((l) => JSON.parse(l).ev)).toEqual(["room-failed"])
    expect(said.join()).not.toContain("lost")
    errors.mockRestore()
    await inside(name, (sql) => sql.exec("DROP TRIGGER broken"))
    expect([await rows(name, "turns"), agents.speeches]).toEqual([[], []])
    const again = await ConversationTab.open(name, ANA)
    again.post("lost", "p")
    expect(await again.posted("p")).toBe(2)
    await until(() => bruno.texts.includes("lost"), "bruno sees it")
    expect([bruno.texts, bruno.closed]).toEqual([["first", "lost"], null])
    await until(() => api.log(name).length === 2, "delivered")
    expect((await info(name)).stopped).toBeNull()
  })

  test("typing is presence, and leaves no entry", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const bruno = await ConversationTab.open(name, BRUNO)
    ana.send({ t: "here", kit: { typing: CHAT } })
    const typing = () => JSON.stringify(bruno.of("people")).includes("typing")
    await until(typing, "bruno sees it")
    expect(await rows(name, "log")).toEqual([])
  })
})

describe("a refused message", () => {
  test("for being too big tells its sender, and the conversation goes on", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const bruno = await ConversationTab.open(name, BRUNO)
    ana.post(sized(MAX_POST_CHARS + 1), "big")
    expect(await ana.refused("big")).toBe("too_big")
    ana.post(sized(MAX_POST_CHARS), "fits")
    expect(await ana.posted("fits")).toBe(1)
    bruno.post("hi")
    await until(() => ana.texts.includes("hi"), "the next one")
    expect(bruno.of("refused")).toEqual([])
    expect(bruno.messages.has("big")).toBe(false)
    expect(ana.closed).toBeNull()
  })

  test("with the day full drops nobody, and the same one gets in when there is room", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    await limit(name, { maxDayBytes: 10 })
    ana.ask("hi", "1")
    expect(await ana.refused("1")).toBe("day")
    expect([ana.closed, await rows(name, "log")]).toEqual([null, []])
    expect(await rows(name, "turns")).toEqual([])
    await limit(name, {})
    ana.post("hi", "1")
    expect(await ana.posted("1")).toBe(1)
  })

  const id = "p"
  const parts = text("x")
  test.each<[string, object]>([
    ["without saying the conversation", { conversation: undefined, id, parts }],
    ["with an invalid conversation name", { conversation: "a b", id, parts }],
    ["without an id", { parts }],
    ["with the id of an answer", { id: "turn.1", parts }],
    ["without parts", { id }],
    ["with the list of parts empty", { id, parts: [] }],
    ["with a strange part", { id, parts: [{ type: "image" }] }],
    ["for a person", { id, parts, to: ["user:ana"] }],
    ["for four agents", { id, parts, to: Array(4).fill(AGENT) }],
    ["for a single name, outside a list", { id, parts, to: AGENT }],
  ])("%s closes with `bad_message` and saves nothing", async (_, post) => {
    const name = wiki()
    const eve = await ConversationTab.open(name, "user:eve")
    eve.send({ t: "post", conversation: CHAT, ...post })
    expect((await eve.out()).code).toBe(Close.bad_message)
    expect([await rows(name, "log"), agents.speeches]).toEqual([[], []])
  })

  test("of a type the room does not know is ignored", async () => {
    const ana = await ConversationTab.open(wiki(), ANA)
    ana.send({ t: "react", id: "1" })
    ana.ws.send(new Uint8Array([1, 2, 3]))
    ana.post("hi")
    await until(() => ana.texts.includes("hi"), "still here")
    expect(ana.closed).toBeNull()
  })
})

describe("a read-only person", () => {
  const READ_ONLY = { code: Close.forbidden, reason: "read only" }

  test("does not write or call an agent: closes with `forbidden`", async () => {
    const name = wiki()
    const eve = await ConversationTab.open(name, "user:eve", { level: "read" })
    eve.ask("forged", "1")
    expect(await eve.out()).toEqual(READ_ONLY)
    expect(await rows(name, "log")).toEqual([])
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("right", "1")
    const speech = await agents.turn()
    expect(speech.request.messages.map((m) => textOf(m.parts))).toEqual([
      "right",
    ])
  })

  test("does not stop an answer, but follows it", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    const eve = await ConversationTab.open(name, "user:eve", { level: "read" })
    ana.ask("?")
    const speech = await agents.turn()
    speech.say("hi")
    await eve.heard("hi")
    eve.stop(speech.request.turn)
    expect(await eve.out()).toEqual(READ_ONLY)
    speech.finish()
    expect((await ana.answered())[0]?.status).toBe("done")
  })
})

describe("someone who enters", () => {
  test("gets the last 50, and sees that there are more", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    for (let i = 1; i <= 60; i++) ana.post(`${i}`)
    await until(() => ana.list.length === 60, "all")
    const { list } = await ConversationTab.open(name, BRUNO)
    expect([list.length, list[0]?.seq, list.at(-1)?.seq]).toEqual([50, 11, 60])
    expect(list).toEqual(ana.list.slice(10))
  })

  test("gets up to 1 million characters, with what is being written", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    for (let i = 0; i < 25; i++) ana.post(sized(MAX_POST_CHARS), `m${i}`)
    await ana.posted("m24")
    const opening = async () => {
      const [frame] = (await ConversationTab.open(name, BRUNO)).of(
        "conversation",
      )
      const { messages, answering } = frame as unknown as {
        messages: Message[]
        answering: unknown[]
      }
      return [JSON.stringify(frame).length, messages.length, answering.length]
    }
    const [alone = 0, count] = await opening()
    expect(alone).toBeLessThanOrEqual(1_000_000)
    expect(count).toBe(19)
    ana.ask("?", "q", [AGENT, "agent:reviewer"])
    const half = "y".repeat(MAX_ANSWER_CHARS / 2 + 10)
    for (const n of [0, 1]) (await agents.turn(n)).say(half)
    await until(
      async () =>
        (await stateOf(name)).answering.every((l) => textOf(l.parts) === half),
      "both long",
    )
    const [total = 0, older = 0, answering] = await opening()
    expect(total).toBeLessThanOrEqual(1_000_000)
    expect([older > 10, answering]).toEqual([true, 1])
  })
})

describe("a room that sleeps, crashes or goes cold", () => {
  test("comes back the same after sleeping with people inside", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.post("first", "m1")
    await ana.posted("m1")
    await until(async () => (await info(name)).pending === 0, "delivered")
    await evictDurableObject(stubOf(name))
    const bruno = await ConversationTab.open(name, BRUNO)
    expect(bruno.list).toEqual(ana.list)
    ana.post("later")
    await until(() => bruno.texts.includes("later"), "goes on")
  })

  test("comes back from the API, and still does not repeat what it already has", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("hi", "1")
    const speech = await agents.turn()
    speech.say("hello")
    speech.finish()
    await ana.answered()
    ana.ws.close(1000)
    await until(async () => (await expire(name)).expired, "expired")
    const again = await ConversationTab.open(name, ANA)
    expect(again.list).toEqual(ana.list)
    again.post("hi", "1")
    expect(await again.posted("1")).toBe(1)
    again.post("all good?", "2")
    expect(await again.posted("2")).toBe(3)
    await until(() => api.log(name).length === 3, "only the new one")
  })

  const line = (seq: number, kind: string, data: object): LogEntry => ({
    seq,
    kind,
    actor: ANA,
    by: null,
    at: 1_766_400_000_000 + seq,
    binds: null,
    data: toBase64(new TextEncoder().encode(JSON.stringify(data))),
  })

  test("an id that the API says already exists does not get in again, even outside the history", async () => {
    const name = wiki()
    const said = { id: "m90", parts: text("hi"), status: "done" }
    const cold = {
      ...{ last: 90, snapshot: null, clients: [] },
      entries: [line(90, "message", said)],
      ids: [
        ["old-hers", 3, ANA],
        ["old-his", 4, BRUNO],
        ["m90", 90, ANA],
      ],
    }
    api.on.set("state", () => Response.json(cold))
    const tab = await ConversationTab.open(name, ANA)
    const known = async (ana: ConversationTab) => {
      ana.ask("again", "old-hers")
      expect(await ana.posted("old-hers")).toBe(3)
      ana.post("again", "m90")
      expect(await ana.posted("m90")).toBe(90)
      ana.ask("in place of his", "old-his")
      expect(await ana.refused("old-his")).toBe("conflict")
      const person = { actor: BRUNO, by: undefined, to: [AGENT] }
      const res = await sayAs(name, "again", { ...person, id: "old-his" })
      expect(await res.json()).toEqual({ seq: 4, repeated: true })
      expect((await info(name)).seq).toBe(90)
    }
    await known(tab)
    await evictDurableObject(stubOf(name))
    await known(await ConversationTab.open(name, ANA))
    expect(agents.speeches).toEqual([])
    tab.post("new", "new")
    expect(await tab.posted("new")).toBe(91)
  })

  test("is rebuilt from the end of the conversation alone, and skips an entry it does not know", async () => {
    const name = wiki()
    const said = { id: "m90", parts: text("hi"), status: "done" }
    const entries = [line(90, "message", said), line(91, "reaction", {})]
    api.on.set("state", () =>
      Response.json({ last: 91, snapshot: null, entries, clients: [] }),
    )
    const ana = await ConversationTab.open(name, ANA)
    expect(ana.list).toMatchObject([{ id: "m90", seq: 90, parts: text("hi") }])
    ana.post("continue", "s")
    expect(await ana.posted("s")).toBe(92)
  })
})

describe("what the API asks for", () => {
  test("`state` returns the conversation as it is now, with what is being written", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q")
    const speech = await agents.turn()
    speech.say("one")
    await ana.heard("one")
    const { turn: id } = speech.request
    expect(await stateOf(name)).toMatchObject({
      seq: 1,
      messages: [{ id: "q", seq: 1, actor: ANA, to: [AGENT] }],
      answering: [
        { id, agent: AGENT, by: ANA, replyTo: "q", parts: text("one") },
      ],
    })
  })

  test.each<[string, object]>([
    ["state", {}],
    ["state", { block: CHAT }],
    ["message", {}],
    ["message", { conversation: CHAT, id: "1", parts: text("hi") }],
    ["resume", { block: "conversation:" }],
    ["erase", { block: "conversation:a b" }],
  ])(
    "`%s` with %j makes no sense: 400, and no block opens",
    async (action, body) => {
      const name = wiki()
      const res = await internal(name, action, body)
      expect([res.status, await res.json()]).toEqual([
        400,
        { code: "bad_request" },
      ])
      expect([(await infoOf(name)).blocks, api.asked]).toEqual([{}, []])
    },
  )
})
