import {
  abortAllDurableObjects,
  evictDurableObject,
  runDurableObjectAlarm,
} from "cloudflare:test"
import { ANSWER_MS, Close } from "@netunolabs/relay-contract"
import type { Claims } from "@netunolabs/relay-contract/ticket"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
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
  CHAT_BLOCK,
  expire,
  type FakeApi,
  info,
  infoOf,
  inside,
  internal,
  kick,
  limit,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"
import { longRings } from "./long-timers.ts"

let api: FakeApi
let agents: Agents
beforeEach(() => {
  api = mockApi()
  agents = new Agents(api)
})

const ANA = "user:ana"
const BRUNO = "user:bruno"
const RESTART = { status: "interrupted", reason: "restart", replyTo: "q" }

/** A question, with the answer already started and someone else watching. */
async function asking(
  actor = ANA,
  claims: Partial<Claims> = {},
  name = wiki(),
) {
  const bruno = await ConversationTab.open(name, BRUNO)
  const ana = await ConversationTab.open(name, actor, claims)
  ana.ask("?", "q")
  const speech = await agents.turn()
  speech.say("so far")
  await bruno.heard("so far")
  return { name, ana, bruno, speech }
}

const onDisk = async (name: string) =>
  (await rows(name, "turns")).map((r) => textOf(JSON.parse(r.parts as string)))
const saved = (name: string, said: string) =>
  until(async () => (await onDisk(name)).includes(said), "saved")

describe("the room crashes in the middle of an answer", () => {
  test("and closes the message with what was saved and who asked", async () => {
    const { name, speech } = await asking()
    await saved(name, "so far")
    speech.say(", and the rest")
    await abort(name)
    const { messages, answering } = await stateOf(name)
    expect(answering).toEqual([])
    expect(messages.at(-1)).toMatchObject({
      ...RESTART,
      id: speech.request.turn,
      actor: AGENT,
      by: ANA,
    })
    expect(textOf(messages.at(-1)?.parts)).toMatch(/^so far/)
    await until(() => api.log(name).length === 2, "delivered")
    expect(savedOf(api.log(name)[1])).toMatchObject(RESTART)
    expect(await rows(name, "turns")).toEqual([])
    const ana = await ConversationTab.open(name, ANA)
    expect([ana.list.length, ana.answering.size]).toEqual([2, 0])
  })

  test("after a pause: what came before it is saved", async () => {
    const { name, bruno, speech } = await asking()
    await saved(name, "so far")
    speech.say(", and")
    speech.say(" the end")
    await bruno.heard("so far, and the end")
    await saved(name, "so far, and the end")
  })

  test("and cannot save the end: the conversation opens all the same, and the end is left for later", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const { name, speech } = await asking()
    const { turn } = speech.request
    await inside(name, (sql) =>
      sql.exec(
        "CREATE TRIGGER broken BEFORE INSERT ON log BEGIN SELECT RAISE(ABORT, 'disk'); END",
      ),
    )
    await abort(name)
    const ana = await ConversationTab.open(name, ANA)
    expect([ana.closed, ana.list.map((m) => m.id)]).toEqual([null, ["q"]])
    const said = errors.mock.calls.flat().filter((l) => l.includes("turn-lost"))
    expect(said.map((l) => JSON.parse(l).turn)).toEqual([turn])
    errors.mockRestore()
    await inside(name, (sql) => sql.exec("DROP TRIGGER broken"))
    await abort(name)
    const { messages } = await stateOf(name)
    expect(messages.at(-1)).toMatchObject({ ...RESTART, id: turn, seq: 2 })
    expect(await rows(name, "turns")).toEqual([])
  })

  test("and, with nobody watching, the alarm closes and delivers", async () => {
    const { name, ana, bruno } = await asking()
    await saved(name, "so far")
    ana.ws.close(1000)
    bruno.ws.close(1000)
    await wait(100)
    const due = await inside(name, (_, state) => state.storage.getAlarm())
    expect(due).toBeLessThan(Date.now() + 61_000)
    await abortAllDurableObjects()
    await runDurableObjectAlarm(stubOf(name))
    await until(() => api.log(name).length === 2, "delivered")
    expect(savedOf(api.log(name)[1])).toMatchObject(RESTART)
  })
})

describe("the database stops saving in the middle of an answer", () => {
  const breakOn = (name: string, what: string) =>
    inside(name, (sql) =>
      sql.exec(
        `CREATE TRIGGER broken BEFORE ${what} BEGIN SELECT RAISE(ABORT, 'disk'); END`,
      ),
    )
  const mend = (name: string) =>
    inside(name, (sql) => sql.exec("DROP TRIGGER broken"))
  const hear = () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    return (name: string) =>
      errors.mock.calls
        .flat()
        .filter((l) => l.includes(name))
        .map((l) => JSON.parse(l).ev)
  }
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("and, when it comes back, the answer that already ended goes out whole to everyone", async () => {
    const said = hear()
    const { name, bruno, speech } = await asking()
    await breakOn(name, "INSERT ON log")
    speech.say(", and the end")
    speech.finish()
    await until(() => said(name).length, "write failed")
    await wait(1_200)
    const carla = await ConversationTab.open(name, "user:carla")
    for (const tab of [bruno, carla]) {
      await tab.heard("so far, and the end")
      expect(tab.answers).toEqual([])
    }
    await mend(name)
    for (const tab of [bruno, carla]) {
      expect(await tab.answered()).toMatchObject([
        { status: "done", parts: text("so far, and the end") },
      ])
      expect(tab.answering.size).toBe(0)
    }
    expect(await rows(name, "turns")).toEqual([])
    await until(() => api.log(name).length === 2, "delivered")
    expect(said(name)).toEqual(["write-failed"])
  })

  test("and warns again if it had already failed before, and the end does not get in", async () => {
    const said = hear()
    const { name, speech } = await asking()
    await breakOn(name, "UPDATE ON turns")
    speech.say(", and more")
    await until(() => said(name).length === 1, "first warning")
    await mend(name)
    await saved(name, "so far, and more")
    await breakOn(name, "INSERT ON log")
    speech.finish()
    await until(() => said(name).length === 2, "second warning")
    await mend(name)
  })

  test("and the conversation deleted in the meantime does not come back", async () => {
    const said = hear()
    const { name, speech } = await asking()
    await breakOn(name, "INSERT ON log")
    speech.finish()
    await until(() => said(name).length, "write failed")
    await internal(name, "erase", { at: Date.now() })
    await wait(1_200)
    expect(await rows(name, "log")).toEqual([])
    expect(await rows(name, "turns")).toEqual([])
  })

  test("and later saves what a paused agent already said, without holding the other one", async () => {
    const said = hear()
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q", [AGENT, "agent:reviewer"])
    const writer = await agents.turnOf(AGENT)
    const reviewer = await agents.turnOf("agent:reviewer")
    await breakOn(name, `UPDATE ON turns WHEN OLD.agent = '${AGENT}'`)
    writer.say("one")
    reviewer.say("two")
    await saved(name, "two")
    expect(await onDisk(name)).not.toContain("one")
    await mend(name)
    await saved(name, "one")
    expect(said(name)).toEqual(["write-failed"])
  })
})

describe("an empty room with an agent writing", () => {
  test("does not go cold, and the alarm comes back until the answer ends", async () => {
    const { name, ana, bruno, speech } = await asking()
    ana.ws.close(1000)
    bruno.ws.close(1000)
    await until(async () => (await info(name)).pending === 0, "delivered")
    expect(await expire(name)).toEqual({ expired: false, pending: 0 })
    await runDurableObjectAlarm(stubOf(name))
    const due = await inside(name, (_, state) => state.storage.getAlarm())
    expect(due).toBeLessThan(Date.now() + 61_000)
    speech.say("!")
    speech.finish()
    await until(() => api.log(name).length === 2, "delivered")
    expect(savedOf(api.log(name)[1])).toMatchObject({
      status: "done",
      parts: text("so far!"),
    })
    await until(async () => (await expire(name)).expired, "cooled")
  })

  test("sleeps again when the answer ends", async () => {
    const rang = longRings()
    const { name, bruno, speech } = await asking()
    speech.finish()
    await bruno.answered()
    const { bootedAt } = await info(name)
    rang.length = 0
    const began = Date.now()
    await evictDurableObject(stubOf(name))
    // It waits for whatever keeps the room awake, and a delivery would for `ANSWER_MS`.
    expect(Date.now() - began).toBeLessThan(ANSWER_MS / 2)
    expect(rang).toEqual([])
    expect((await info(name)).bootedAt).toBeGreaterThan(bootedAt)
    bruno.post("continue", "2")
    expect(await bruno.posted("2")).toBe(3)
  })
})

describe("the API down", () => {
  test("in the middle of the delivery does not lose the answer", async () => {
    api.sync = "down"
    const { name, bruno, speech } = await asking()
    speech.finish()
    await bruno.answered()
    expect(api.log(name)).toEqual([])
    api.sync = "ok"
    await until(async () => (await expire(name)).pending === 0, "delivered")
    expect(api.log(name).map((e) => savedOf(e).id)).toEqual([
      "q",
      speech.request.turn,
    ])
  })
})

describe("deleting the conversation", () => {
  const erase = (name: string, at = Date.now()) =>
    internal(name, "erase", { at })
  const left = async (name: string) =>
    Promise.all(
      ["log", "messages", "turns"].map(
        async (t) => (await rows(name, t)).length,
      ),
    )
  /** The API answers a delivery by saying what it deleted. */
  const goneFrom = (what: object) => (name: string) => {
    api.state = "down"
    const gone = { outcome: "gone", at: Date.now(), ...what }
    api.answer = () => Response.json(gone)
    return until(async () => {
      await expire(name)
      return !(await info(name)).loaded
    }, "gone")
  }
  const eraseConversation = (name: string) =>
    internal(name, "erase", { block: CHAT_BLOCK })
  const DOORS: [string, boolean, (name: string) => Promise<unknown>][] = [
    ["the room, by a request from the API", true, erase],
    ["the room, in the answer to a delivery", true, goneFrom({ room: true })],
    ["only it, by a request from the API", false, eraseConversation],
    ["only it, in the answer to a delivery", false, goneFrom({})],
  ]

  test.each(DOORS)(
    "in the middle of an answer saves nothing after that (%s)",
    async (_, whole, open) => {
      const errors = vi.spyOn(console, "error")
      const name = wiki()
      // Nothing is delivered by itself: the question is still only in the room when it goes.
      await limit(name, { conversationSyncMs: 60_000 })
      const { ana, bruno, speech } = await asking(ANA, {}, name)
      const seen = bruno.frames.length
      await open(name)
      if (whole) expect((await ana.out()).code).toBe(Close.kicked)
      else {
        const shut = { t: "shut", block: CHAT_BLOCK, code: "not_found" }
        await until(() => ana.of("shut").length, "shut")
        expect([ana.of("shut"), ana.closed]).toEqual([[shut], null])
      }
      await until(() => speech.cancelled, "hung up")
      speech.say("too late")
      speech.finish()
      await wait(1_200)
      expect(await left(name)).toEqual([0, 0, 0])
      const connections = whole ? 0 : 2
      expect(await infoOf(name)).toMatchObject({ connections, blocks: {} })
      await expire(name)
      expect(api.log(name)).toEqual([])
      const later = bruno.frames.slice(seen).map((f) => f.t)
      expect(later).not.toContain("message")
      expect(errors.mock.calls.flat().join()).not.toContain(name)
      errors.mockRestore()
    },
  )

  test("only it leaves everyone in the room, and opened again it starts over", async () => {
    const { name, ana, bruno, speech } = await asking()
    await until(() => api.log(name).length === 1, "delivered")
    expect(await (await eraseConversation(name)).json()).toEqual({ closed: 2 })
    api.fill(name, CHAT_BLOCK, [])
    await until(() => ana.of("shut").length, "shut")
    ana.post("for nobody", "x")
    ana.send({ t: "open", block: CHAT_BLOCK })
    await until(() => ana.of("conversation").length === 2, "opened again")
    expect(ana.of("conversation")[1]).toMatchObject({
      messages: [],
      answering: [],
    })
    speech.finish()
    ana.post("again", "q")
    expect(await ana.posted("q")).toBe(1)
    await until(() => api.log(name).length === 1, "delivered again")
    expect(api.log(name).map((e) => savedOf(e).parts)).toEqual([text("again")])
    await until(() => ana.of("posted").length > 1, "posted again")
    expect(ana.of("posted").map((f) => f.id)).toEqual(["q", "q"])
    expect(bruno.of("message")).toHaveLength(1)
  })

  test("before the agent starts saves nothing either", async () => {
    api.sync = "down"
    const held = Promise.withResolvers<void>()
    let [arrived, late] = [false, false]
    api.on.set("turn", async () => {
      arrived = true
      while (!late) await wait(5)
      held.resolve()
      return new Response('{"type":"text","delta":"secret"}\n{"type":"finish"}')
    })
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?")
    await until(() => arrived, "asked")
    await erase(name)
    late = true
    await held.promise
    await wait(100)
    expect(await left(name)).toEqual([0, 0, 0])
  })

  test("late cuts whoever entered after it, and none of that speaks in the new conversation", async () => {
    const { name, ana, speech } = await asking()
    await erase(name, Date.now() - 5_000)
    await ana.out()
    await until(() => speech.cancelled, "hung up")
    api.fill(name, CHAT_BLOCK, [])
    const carla = await ConversationTab.open(name, "user:carla")
    speech.finish()
    await wait(100)
    expect([carla.list, carla.answering.size]).toEqual([[], 0])
    expect(carla.of("message")).toEqual([])
    carla.ask("again?", "q")
    expect(await carla.posted("q")).toBe(1)
  })
})

describe("kicking in the middle of an answer", () => {
  const revoke = async (name: string, who: string, at = Date.now()) =>
    expect((await kick(name, who, at)).status).toBe(200)
  const REVOKED = {
    status: "interrupted",
    reason: "revoked",
    parts: text("so far"),
  }

  test.each([ANA, AGENT, "*"])(
    "%s cuts it, and what already went out stays",
    async (who) => {
      const { name, ana, speech } = await asking()
      await revoke(name, who)
      await until(() => speech.cancelled, "hung up")
      await until(() => api.log(name).length === 2, "delivered")
      expect(savedOf(api.log(name)[1])).toMatchObject(REVOKED)
      if (who === AGENT) expect(ana.closed).toBeNull()
      else expect((await ana.out()).code).toBe(Close.kicked)
      speech.finish()
      await wait(50)
      expect((await rows(name, "log")).length).toBe(2)
    },
  )

  test.each([ANA, AGENT, "*"])(
    "%s cuts it even when late, if it came after the ticket of whoever asked",
    async (who) => {
      const iat = Date.now() - 3_000
      const { name, bruno, speech } = await asking(ANA, { iat })
      await revoke(name, who, iat - 1)
      expect((await stateOf(name)).answering).toHaveLength(1)
      await revoke(name, who, iat + 1_000)
      expect(await bruno.answered()).toMatchObject([REVOKED])
      await until(() => speech.cancelled, "hung up")
    },
  )

  test.each(["agent:reviewer", "user:carla"])(
    "%s cuts what one agent asked another on someone's behalf",
    async (who) => {
      const by = "user:carla"
      const { name, bruno, ana } = await asking("agent:reviewer", { by })
      await revoke(name, who)
      expect(await bruno.answered()).toMatchObject([REVOKED])
      expect((await ana.out()).code).toBe(Close.kicked)
    },
  )

  test("whoever leaves receives nothing more, not even how the answer ended", async () => {
    const { name, ana, bruno, speech } = await asking()
    speech.say(", and a secret")
    await wait(3)
    await revoke(name, ANA)
    await bruno.answered()
    expect(ana.answers).toEqual([])
    expect(ana.frames.at(-1)?.t).not.toBe("message")
  })

  test("the session closes the tab, and the answer goes on to the end", async () => {
    const { name, ana, bruno, speech } = await asking()
    await revoke(name, "session:s1")
    await until(() => ana.closed && bruno.closed, "both out")
    speech.finish()
    await until(() => api.log(name).length === 2, "delivered")
    expect(savedOf(api.log(name)[1])).toMatchObject({ status: "done" })
  })

  test("another person, or an older time, does not cut it", async () => {
    const { name, bruno, speech } = await asking()
    const before = Date.now() - 60_000
    for (const who of [ANA, AGENT, "*"]) await revoke(name, who, before)
    for (const who of ["user:carla", "agent:reviewer"]) await revoke(name, who)
    speech.say("!")
    speech.finish()
    expect(await bruno.answered()).toMatchObject([
      { status: "done", parts: text("so far!") },
    ])
  })

  test("an agent only cuts its own", async () => {
    const name = wiki()
    const ana = await ConversationTab.open(name, ANA)
    ana.ask("?", "q", [AGENT, "agent:reviewer"])
    const other = await agents.turnOf("agent:reviewer")
    await agents.turnOf(AGENT)
    await revoke(name, AGENT)
    expect(await ana.answered()).toMatchObject([
      { actor: AGENT, reason: "revoked" },
    ])
    other.say("still here")
    other.finish()
    expect((await ana.answered(2))[1]).toMatchObject({
      actor: "agent:reviewer",
      status: "done",
    })
  })
})
