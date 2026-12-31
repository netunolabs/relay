import { Close, DOC, packDoc, packOpen } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Tab } from "./conversation-peer.ts"
import {
  CHAT,
  CHAT_BLOCK,
  dial,
  env,
  expire,
  type FakeApi,
  info,
  inside,
  internal,
  kick,
  limit,
  mockApi,
  Peer,
  refusal,
  room,
  textPartsOf,
  ticket,
  tweak,
  until,
} from "./harness.ts"

type Level = "debug" | "info" | "log" | "warn" | "error"

const LEVELS: Level[] = ["debug", "info", "log", "warn", "error"]
const SECRET = "the secret of Ana"

let api: FakeApi
let lines: { level: Level; text: string }[]
let points: AnalyticsEngineDataPoint[]

beforeEach(() => {
  api = mockApi()
  lines = []
  points = []
  for (const level of LEVELS)
    vi.spyOn(console, level).mockImplementation((...args) => {
      lines.push({ level, text: args.map(String).join(" ") })
    })
  vi.spyOn(env.METRICS, "writeDataPoint").mockImplementation((point = {}) => {
    points.push(point)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

// The room of another test may still speak now: only this test's room counts.
const allOf = (name: string) =>
  lines
    .filter((l) => l.text.includes(name))
    .map(({ level, text }) => ({ level, ...JSON.parse(text) }))
const linesOf = (name: string) => allOf(name).filter((l) => l.ev !== "measure")

const outcomesOf = (name: string, ev: string) =>
  points
    .filter((p) => p.indexes?.[0] === ev && p.blobs?.[0] === name)
    .map((p) => p.blobs?.[3])

// In base64, the same text has three forms, depending on what comes before it.
const shapesOf = (text: string) => [
  text,
  ...[0, 1, 2].map((n) => btoa("x".repeat(n) + text).slice(n ? 4 : 0, -4)),
]

function expectNoLeak(...secrets: string[]) {
  const out = JSON.stringify([lines, points])
  for (const secret of secrets)
    for (const shape of shapesOf(secret)) expect(out).not.toContain(shape)
}

async function enter(name: string) {
  const token = await ticket(name, "user:ana")
  const ws = await dial(name, token, undefined, `?conversation=${CHAT}`)
  ws.accept()
  const post = { t: "post", conversation: CHAT }
  const say = (text: string) => {
    const said = { id: crypto.randomUUID(), parts: textPartsOf(text) }
    ws.send(JSON.stringify({ ...post, ...said }))
  }
  await until(async () => (await info(name)).members === 1, "entered")
  return { ws, token, say }
}

type Entered = Awaited<ReturnType<typeof enter>>
type Trouble = (name: string, ana: Entered) => unknown

const troubles: [string, Level, string, Trouble][] = [
  [
    "a message that is not JSON",
    "warn",
    "bad-message",
    (_, { ws }) => ws.send(SECRET),
  ],
  [
    "a cut JSON",
    "warn",
    "bad-message",
    (_, { ws }) => ws.send(`{"text":"${SECRET}`),
  ],
  [
    "a JSON with something after it",
    "warn",
    "bad-message",
    (_, { ws }) => ws.send(`{"t":"post"} ${SECRET}`),
  ],
  ["a list", "warn", "bad-message", (_, { ws }) => ws.send(`["${SECRET}"]`)],
  [
    "a message without an id",
    "warn",
    "bad-message",
    (_, { ws }) =>
      ws.send(
        JSON.stringify({
          t: "post",
          conversation: CHAT,
          parts: textPartsOf(SECRET),
        }),
      ),
  ],
  [
    "an edit cut in the middle",
    "warn",
    "bad-message",
    async (name, { ws }) => {
      ws.send(packOpen({ n: 1, editor: 0, vector: new Uint8Array() }))
      const open = async () => (await info(name, DOC)).members === 1
      await until(open, "the doc")
      ws.send(packDoc("edit", 1, new TextEncoder().encode(`\0${SECRET}`)))
    },
  ],
  [
    "an error of the room itself",
    "error",
    "room-failed",
    async (name, { say }) => {
      await tweak(name, {
        received() {
          throw new Error("broken")
        },
      })
      say(SECRET)
    },
  ],
  [
    "the full day",
    "error",
    "day-full",
    async (name, { say }) => {
      await limit(name, { maxDayBytes: 1 })
      say(SECRET)
    },
  ],
  [
    "the API down",
    "warn",
    "outbox-retry",
    (_, { say }) => {
      api.sync = "down"
      say(SECRET)
    },
  ],
  [
    "the API down for a long time",
    "warn",
    "outbox-late",
    async (name, { say }) => {
      api.sync = "down"
      // Only the last call delivers: an earlier failure would not be late yet.
      await tweak(name, { work: async () => {} })
      say(SECRET)
      await until(async () => (await info(name)).seq === 1, "written")
      await inside(name, (sql) => {
        sql.exec("UPDATE log SET at = at - 300000")
      })
      await expire(name)
    },
  ],
  [
    "the API error that quotes what it received",
    "warn",
    "outbox-retry",
    (_, { say }) => {
      const error = `invalid line: ${SECRET}`
      api.answer = () => Response.json({ error }, { status: 500 })
      say(SECRET)
    },
  ],
  [
    "the API with another history",
    "error",
    "outbox-stopped",
    (_, { say }) => {
      api.sync = "reject"
      say(SECRET)
    },
  ],
]

describe("the lines of the log", () => {
  test.each(troubles)(
    "%s is %s, without the text or the ticket",
    async (_, level, ev, cause) => {
      const name = room()
      const ana = await enter(name)
      await cause(name, ana)
      await until(() => linesOf(name).some((l) => l.ev === ev), ev)
      for (const line of linesOf(name))
        expect(line).toMatchObject({
          level,
          ev,
          room: name,
          version: env.VERSION,
        })
      expectNoLeak(SECRET, ana.token)
    },
  )

  test("a block that does not load is an error, and so is a room that breaks at the door, with 4503", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    api.state = "down"
    const ana = await Tab.open(name, "user:ana")
    ana.send({ t: "open", block: CHAT_BLOCK })
    await until(() => ana.of("shut").length, "shut")
    await tweak(name, {
      fetch() {
        throw new Error("debug abort")
      },
    })
    expect(await refusal(name, token)).toEqual({
      code: Close.unavailable,
      reason: "room unavailable",
    })
    const base = { level: "error", room: name, version: env.VERSION }
    expect(linesOf(name)).toEqual([
      {
        ...{ ...base, ev: "load-failed", block: CHAT_BLOCK },
        error: "Error: state 503",
      },
      { ...base, ev: "connect-failed", error: "Error: debug abort" },
    ])
    expect(outcomesOf(name, "admit")).toEqual(["open", "room unavailable"])
    expect(ana.closed).toBeNull()
    expectNoLeak(token)
  })

  test("a kick that a room does not confirm is an error", async () => {
    const name = room()
    await tweak(name, {
      fetch() {
        throw new Error("debug abort")
      },
    })
    const res = await kick(name, "user:ana")
    expect([res.status, await res.json()]).toEqual([
      502,
      expect.objectContaining({ failed: [name] }),
    ])
    expect(linesOf(name)).toEqual([
      {
        level: "error",
        ev: "kick-failed",
        room: name,
        version: env.VERSION,
        error: "Error: debug abort",
      },
    ])
  })

  test("kicking and deleting leave one line each, without saying who left", async () => {
    const name = room()
    for (const actor of ["user:ana", "user:bruno"]) await Peer.open(name, actor)
    await (await kick(name, "user:ana")).text()
    await (await internal(name, "erase", { at: Date.now() })).text()
    const base = { level: "info", room: name, version: env.VERSION }
    expect(linesOf(name)).toEqual([
      { ...base, ev: "kick", names: 1, closed: 1 },
      { ...base, ev: "kick", names: 1, closed: 1 },
      { ...base, ev: "erase", closed: 1 },
    ])
  })

  const UPDATED = "Durable Object reset because its code was updated."

  test.each([
    ["debug abort", "error"],
    [UPDATED, "warn"],
  ])(
    "an internal request that the room does not answer (%s) is %s, and the caller gets 503",
    async (cause, level) => {
      const name = room()
      await tweak(name, {
        fetch() {
          throw new Error(cause)
        },
      })
      const res = await internal(name, "state")
      const error = `Error: ${cause}`
      const said = [res.status, await res.json()]
      expect(said).toEqual([503, { code: "unavailable" }])
      expect(linesOf(name)).toMatchObject([
        { level, ev: "call-failed", action: "state", error },
      ])
    },
  )

  test("what the room refuses without logging comes out only as a code", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana", { name: SECRET })
    ana.say(SECRET.repeat(3_500), "big")
    const refused = () => ana.frames.find((f) => f.t === "refused")
    expect(await until(refused, "refused")).toMatchObject({
      ...{ id: "big", code: "too_big" },
    })
    ana.send({ t: "here", state: SECRET.repeat(300) })
    await ana.out()
    const eve = await Peer.open(name, "user:eve", { level: "read" })
    eve.say(SECRET)
    await eve.out()
    expect(outcomesOf(name, "left")).toEqual(["4413", "4405"])
    expect(linesOf(name)).toEqual([])
    expectNoLeak(SECRET)
  })
})
