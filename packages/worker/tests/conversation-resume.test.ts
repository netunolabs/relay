import { type Part, TURN_QUIET_MS } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { converse, type Exchange, RESUME_MS } from "../src/conversation/turn.ts"
import {
  AGENT,
  Agents,
  ConversationTab,
  rows,
  type Speech,
  stateOf,
  text,
  textOf,
} from "./conversation-peer.ts"
import {
  abort,
  type FakeApi,
  inside,
  internal,
  kick,
  limit,
  mockApi,
  until,
  wait,
  wiki,
} from "./harness.ts"
import { holdLongTimers } from "./long-timers.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})

const ANA = "user:ana"
const BRUNO = "user:bruno"
const CARLA = "user:carla"

/** An answer that has already said "so far", marked `7` and said a little more. */
async function marked(more = ", and a tail") {
  const name = wiki()
  const ana = await ConversationTab.open(name, ANA)
  ana.ask("?", "q")
  const speech = await agents.turn()
  speech.say("so far")
  speech.mark("7")
  if (more) speech.say(more)
  await ana.heard(`so far${more}`)
  return { name, ana, speech }
}

const cuts: [string, (s: Speech) => void][] = [
  ["the network goes down", (s) => s.fail()],
  ["the API hangs up without an end", (s) => s.close()],
  ["a damaged line comes", (s) => s.raw("junk\n")],
]

describe("the connection to the API drops in the middle of an answer", () => {
  test.each(cuts)(
    "%s: the room continues from the last mark",
    async (_, cut) => {
      const { name, ana, speech } = await marked()
      cut(speech)
      const again = await agents.turn(1)
      expect(again.request).toMatchObject({
        ...{ turn: speech.request.turn, agent: AGENT, by: ANA, replyTo: "q" },
        ...{ room: name, after: "7" },
      })
      expect(again.request.messages.map((m) => m.id)).toEqual(["q"])
      // What came after the mark comes again: on the screen, it cannot show up twice.
      again.say(", and the rest")
      await ana.heard("so far, and the rest")
      again.say(", and the end")
      again.finish()
      expect(await ana.answered()).toMatchObject([
        {
          ...{ id: speech.request.turn, status: "done" },
          parts: text("so far, and the rest, and the end"),
        },
      ])
      expect(ana.gaps).toBe(0)
      expect(agents.speeches).toHaveLength(2)
    },
  )

  test("with nothing after the mark, the screen does not even notice", async () => {
    const { ana, speech } = await marked("")
    speech.fail()
    const again = await agents.turn(1)
    again.say("!")
    await ana.heard("so far!")
    expect(ana.of("answering")).toHaveLength(1)
  })

  test("whoever is watching loses nothing while it is not back", async () => {
    const { name, ana, speech } = await marked()
    speech.fail()
    const bruno = await ConversationTab.open(name, BRUNO)
    for (const tab of [ana, bruno])
      expect(textOf([...tab.answering.values()][0]?.parts)).toBe(
        "so far, and a tail",
      )
    ana.stop(speech.request.turn)
    await bruno.answered()
  })

  test("from drop to drop, each new mark counts", async () => {
    const { ana, speech } = await marked("")
    speech.fail()
    for (const [i, word] of [" one", " two", " three"].entries()) {
      const again = await agents.turn(i + 1)
      expect(again.request.after).toBe(`${7 + i}`)
      again.say(word)
      again.mark(`${8 + i}`)
      again.close()
    }
    const last = await agents.turn(4)
    expect(last.request.after).toBe("10")
    last.finish()
    expect(await ana.answered()).toMatchObject([
      { status: "done", parts: text("so far one two three") },
    ])
  })

  test("without any mark, the answer keeps what it said, as before", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q")
    const speech = await agents.turn()
    speech.say("so far")
    speech.fail()
    expect(await ana.answered()).toMatchObject([
      { status: "interrupted", reason: "cut", parts: text("so far") },
    ])
    expect(agents.speeches).toHaveLength(1)
  })

  test("the API down for a moment: the room insists", async () => {
    const { ana, speech } = await marked("")
    let down = 1
    agents.refuse = () =>
      down-- > 0 ? new Response("", { status: 503 }) : null
    speech.fail()
    const again = await agents.turn(1)
    expect(again.request.after).toBe("7")
    again.finish()
    expect(await ana.answered()).toMatchObject([{ status: "done" }])
  })

  test("the API has no way to continue: everything that went out stays", async () => {
    const { ana, speech } = await marked()
    agents.refuse = () => Response.json({ code: "gone" }, { status: 409 })
    speech.fail()
    expect(await ana.answered()).toMatchObject([
      {
        ...{ status: "interrupted", reason: "cut" },
        parts: text("so far, and a tail"),
      },
    ])
  })

  const silences: [string, (s: Speech) => void, object][] = [
    [
      "drops again, and the API gives up",
      (s) => {
        agents.refuse = () => Response.json({ code: "gone" }, { status: 409 })
        s.close()
      },
      { status: "interrupted", reason: "cut" },
    ],
    [
      "only brings an error",
      (s) => s.say({ type: "error", code: "agent_failed" }),
      { status: "failed", reason: "agent_failed" },
    ],
    [
      "is stopped before it says anything",
      ({ request }) => ana.stop(request.turn),
      { status: "stopped", stoppedBy: ANA },
    ],
  ]
  let ana: ConversationTab
  test.each(silences)(
    "a comeback that %s: everything that was read stays",
    async (_, end, how) => {
      const began = await marked()
      ana = began.ana
      began.speech.fail()
      const again = await agents.turn(1)
      again.mark("7")
      again.say({ type: "ping" })
      await wait(50)
      expect(ana.of("answering")).toHaveLength(1)
      end(again)
      expect(await ana.answered()).toMatchObject([
        { ...how, parts: text("so far, and a tail") },
      ])
    },
  )

  test("the API repeats the mark before continuing: nothing goes out twice", async () => {
    const { ana, speech } = await marked()
    speech.fail()
    const again = await agents.turn(1)
    again.mark("7")
    again.say(", and the end")
    again.finish()
    expect(await ana.answered()).toMatchObject([
      { status: "done", parts: text("so far, and the end") },
    ])
    expect(ana.gaps).toBe(0)
  })

  test("stopping during the wait stops it for good, and the queue goes on", async () => {
    const clock = holdLongTimers()
    const { name, ana, speech } = await marked()
    ana.ask("?", "a1")
    await ana.posted("a1")
    speech.fail()
    await until(() => clock.pauses.length, "waits")
    ana.stop(speech.request.turn)
    expect(await ana.answered()).toMatchObject([
      { status: "stopped", stoppedBy: ANA },
    ])
    expect((await agents.turn(1)).request).toMatchObject({ replyTo: "a1" })
    expect((await agents.turn(1)).request).not.toHaveProperty("after")
    await clock.pass(5_000, name)
    await wait(50)
    expect(agents.speeches).toHaveLength(2)
  })

  test("whoever asked loses access during the wait: the answer does not come back", async () => {
    const clock = holdLongTimers()
    const { name, speech } = await marked()
    const bruno = await ConversationTab.open(name, BRUNO)
    speech.fail()
    await until(() => clock.pauses.length, "waits")
    await kick(name, ANA)
    expect(await bruno.answered()).toMatchObject([{ reason: "revoked" }])
    await clock.pass(5_000, name)
    await wait(50)
    expect(agents.speeches).toHaveLength(1)
  })

  test("the silence deadline does not start over at each try", async () => {
    const clock = holdLongTimers()
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    await limit(name, { turnQuietMs: 1_500 })
    ana.ask("?", "q")
    const speech = await agents.turn()
    speech.mark("0")
    speech.say("hi")
    await ana.heard("hi")
    agents.refuse = () => new Response("", { status: 503 })
    speech.fail()
    await until(() => clock.pauses.length === 1, "first wait")
    await clock.pass(1_000, name)
    await until(() => clock.pauses.length === 2, "second wait")
    await clock.pass(499, name)
    expect((await stateOf(name)).answering).toHaveLength(1)
    await clock.pass(1, name)
    expect(await ana.answered()).toMatchObject([
      { status: "interrupted", reason: "quiet", parts: text("hi") },
    ])
  })
})

describe("the room crashes in the middle of a marked answer", () => {
  test("and comes back: the same turn continues, without repeating or losing", async () => {
    const { name, speech } = await marked()
    await until(
      async () => (await rows(name, "turns"))[0]?.marked !== null,
      "saved past the mark",
    )
    await abort(name)
    const ana = await ConversationTab.open(name, ANA)
    expect(textOf([...ana.answering.values()][0]?.parts)).toBe(
      "so far, and a tail",
    )
    const again = await agents.turn(1)
    expect(again.request).toMatchObject({
      ...{ turn: speech.request.turn, by: ANA, replyTo: "q", after: "7" },
    })
    again.say(", and the end")
    again.finish()
    expect(await ana.answered()).toMatchObject([
      {
        ...{ id: speech.request.turn, status: "done", replyTo: "q", by: ANA },
        parts: text("so far, and the end"),
      },
    ])
    expect(ana.gaps).toBe(0)
    expect(await rows(name, "turns")).toEqual([])
    expect(await rows(name, "calls")).toEqual([])
  })

  test("right after the first mark: it is already on disk", async () => {
    // The save that comes from time to time never does.
    const clock = holdLongTimers()
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q")
    const speech = await agents.turn()
    speech.mark("0")
    speech.say({ type: "ping" })
    await until(
      async () => (await rows(name, "turns"))[0]?.cursor === "0",
      "marked",
    )
    clock.release()
    await abort(name)
    await stateOf(name)
    expect((await agents.turn(1)).request.after).toBe("0")
  })

  test("a drop that only happens with everything marked waits for the first mark", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q")
    const speech = await agents.turn()
    const fall = () => internal(name, "abort", { resumable: true })
    expect((await fall()).status).toBe(409)
    speech.mark("0")
    await until(async () => (await fall()).status === 503, "fell")
    await stateOf(name)
    expect((await agents.turn(1)).request.after).toBe("0")
  })

  test("and the queue waits for it: the answer continues, and only then comes the next one", async () => {
    const { name, ana } = await marked("")
    const carla = await ConversationTab.open(name, CARLA)
    carla.ask("?", "c1")
    await carla.posted("c1")
    ana.ask("?", "a1")
    await ana.posted("a1")
    await until(() => ana.queue.length === 2, "both wait")
    await abort(name)
    const bruno = await ConversationTab.open(name, BRUNO)
    expect([bruno.queue.length, bruno.answering.size]).toEqual([2, 1])
    const again = await agents.turn(1)
    expect(again.request.after).toBe("7")
    again.finish()
    expect((await agents.turn(2)).request).toMatchObject({
      ...{ by: CARLA, replyTo: "c1", answers: ["c1", "a1"] },
    })
  })

  test("an answer to several questions still knows whom it answers", async () => {
    const { name, ana, speech } = await marked("")
    ana.ask("?", "a1")
    ana.ask("?", "a2")
    await ana.posted("a2")
    speech.finish()
    const second = await agents.turn(1)
    second.mark("0")
    await until(
      async () => (await rows(name, "turns"))[0]?.cursor === "0",
      "marked",
    )
    await abort(name)
    await stateOf(name)
    const again = await agents.turn(2)
    expect(again.request).toMatchObject({ answers: ["a1", "a2"], after: "0" })
    again.say("to both")
    again.finish()
    const { messages } = await until(async () => {
      const state = await stateOf(name)
      return state.answering.length ? null : state
    }, "ended")
    expect(messages.at(-1)).toMatchObject({ answers: ["a1", "a2"] })
  })

  test("and whoever asked was kicked before the answer closed: it does not come back", async () => {
    const { name } = await marked("")
    // The kick was noted, and the room crashed before it saved the end.
    await inside(name, (sql) => sql.exec("UPDATE calls SET revoked = 1"))
    await abort(name)
    expect((await stateOf(name)).messages.at(-1)).toMatchObject({
      ...{ status: "interrupted", reason: "revoked", parts: text("so far") },
    })
    await wait(1_100)
    expect(agents.speeches).toHaveLength(1)
  })

  test("the total deadline counts from its start, and not from each comeback", async () => {
    const { name } = await marked("")
    await inside(name, (sql) =>
      sql.exec("UPDATE turns SET at = ?", Date.now() - 3_600_000),
    )
    await abort(name)
    const { messages } = await until(async () => {
      const state = await stateOf(name)
      return state.answering.length ? null : state
    }, "ended")
    expect(messages.at(-1)).toMatchObject({ reason: "too_long" })
    expect(agents.speeches).toHaveLength(1)
  })
})

/** The request of a turn without a room behind it. */
function alone(
  reply: (after: string | null, n: number) => string | number | Response | null,
) {
  const asked: (string | null)[] = []
  let parts: Part[] = []
  let mark: string | null = null
  const exchange: Exchange = {
    ...{ cut: new AbortController(), quietMs: 10_000, maxMs: 10_000 },
    resumeMs: [1, 1, 1],
    request: async (_, after) => {
      const said = reply(after, asked.push(after))
      if (said === null) return new Promise<never>(() => {})
      if (said instanceof Response) return said
      return typeof said === "number"
        ? new Response("", { status: said })
        : new Response(said)
    },
    say: (line) => {
      if (line.type === "text") parts = [...parts, ...text(line.delta)]
      return true
    },
    replace: () => true,
    reach: (cursor) => {
      mark = cursor
    },
    marked: () => mark,
    resumed: vi.fn(),
  }
  return { exchange, asked, said: () => textOf(parts) }
}
const markLine = (cursor: string) =>
  `${JSON.stringify({ type: "mark", cursor })}\n`
const FINISH = '{"type":"finish"}\n'

describe("how many times the room insists", () => {
  test("six, and the pauses fit in the 60 s of silence", () => {
    expect(RESUME_MS).toHaveLength(6)
    expect(RESUME_MS.reduce((sum, ms) => sum + ms)).toBeLessThan(TURN_QUIET_MS)
  })

  test("three drops without news, and it gives up with `cut`", async () => {
    const { exchange, asked } = alone((_, n) => (n === 1 ? markLine("a") : ""))
    expect(await converse(exchange)).toEqual({
      ...{ status: "interrupted", reason: "cut" },
    })
    expect(asked).toEqual([null, "a", "a", "a"])
  })

  test("a new mark renews the tries", async () => {
    const { exchange, asked } = alone((_, n) =>
      n === 12 ? FINISH : n % 3 ? "" : markLine(`${n}`),
    )
    exchange.reach("0")
    expect(await converse(exchange)).toEqual({ status: "done" })
    expect(asked).toHaveLength(12)
  })

  test("so does a connection that lasted, even without a new mark", async () => {
    const { exchange, asked } = alone((_, n) => (n === 12 ? FINISH : ""))
    exchange.steadyMs = 0
    exchange.reach("0")
    expect(await converse(exchange)).toEqual({ status: "done" })
    expect(asked).toHaveLength(12)
  })

  test("a request that the API leaves without an answer counts as a try", async () => {
    const { exchange, asked } = alone((_, n) => (n === 3 ? FINISH : null))
    exchange.muteMs = 20
    exchange.reach("a")
    expect(await converse(exchange)).toEqual({ status: "done" })
    expect(asked).toEqual(["a", "a", "a"])
  })

  test("the silence counts from the drop, and not from the last word", async () => {
    const clock = holdLongTimers()
    let hangUp = () => {}
    const quietly = new ReadableStream({
      start: (out) => {
        out.enqueue(new TextEncoder().encode(markLine("a")))
        hangUp = () => out.close()
      },
    })
    const { exchange } = alone((_, n) =>
      n === 1 ? new Response(quietly) : FINISH,
    )
    Object.assign(exchange, { quietMs: 6_000, resumeMs: [4_000] })
    const ended = converse(exchange)
    await until(() => exchange.marked(), "marked")
    await clock.pass(4_000)
    hangUp()
    await until(() => clock.pauses.length, "waits")
    await clock.pass(4_000)
    expect(await ended).toEqual({ status: "done" })
  })

  test("without managing to come back after the room crashes, the reason is `restart`", async () => {
    const { exchange, asked } = alone(() => 503)
    exchange.reach("a")
    expect(await converse(exchange)).toEqual({
      ...{ status: "interrupted", reason: "restart" },
    })
    expect(asked).toEqual(["a", "a", "a"])
    expect(exchange.resumed).not.toHaveBeenCalled()
  })

  test("before it starts, nothing changes: an API that is down is `failed`", async () => {
    const { exchange } = alone(() => 404)
    expect(await converse(exchange)).toEqual({
      ...{ status: "failed", reason: "http_404" },
    })
  })
})
