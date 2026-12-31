import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { type Block, DOC, kindOf } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Env } from "../src/env.ts"
import { Telemetry } from "../src/telemetry.ts"
import {
  CHAT_BLOCK,
  env,
  expire,
  type FakeApi,
  info,
  internal,
  kick,
  mockApi,
  Peer,
  refusal,
  room,
  stubOf,
  ticket,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
let points: AnalyticsEngineDataPoint[]
let said: string[]

beforeEach(() => {
  api = mockApi()
  points = []
  said = []
  for (const level of ["debug", "info", "log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      said.push(args.map(String).join(" "))
    })
  vi.spyOn(env.METRICS, "writeDataPoint").mockImplementation((point = {}) => {
    points.push(point)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** A state that is valid in the contract, with a snapshot that Yjs does not read. */
const SPOILED = {
  ...{ last: 3, entries: [], clients: [] },
  snapshot: { upto: 3, data: "////", editor: 0 },
}
const GONE = { code: "not_found", status: 404 }
const fail = (why: string): never => {
  throw new Error(why)
}

const measured = (name: string, ev: string) =>
  points.filter((p) => p.indexes?.[0] === ev && p.blobs?.[0] === name)

const point = (
  name: string,
  ev: string,
  outcome: string,
  [count, ms = 0, age = 0]: unknown[],
  block = "",
) => ({
  indexes: [ev],
  blobs: [name, kindOf(name), env.VERSION, outcome, block],
  doubles: [count, ms, age],
})

const atLeast = (min: number) => ({
  asymmetricMatch: (v: unknown) =>
    typeof v === "number" && v >= min && v < 15_000,
})

describe("with DEBUG", () => {
  const measureWith = (change: Partial<Env>) =>
    new Telemetry({ ...env, ...change }, () => "test:1").measure("sync", {
      ...{ outcome: 503, count: 2, ms: 40, age: 50, block: CHAT_BLOCK },
    })

  test("each measure also goes to the log, on a line of its own", () => {
    measureWith({ DEBUG: "1" })
    expect(said.map((line) => JSON.parse(line))).toEqual([
      {
        ...{ ev: "measure", room: "test:1", version: env.VERSION, of: "sync" },
        ...{ outcome: 503, count: 2, ms: 40, age: 50, block: "conversation" },
      },
    ])
    expect(points).toEqual([
      point("test:1", "sync", "503", [2, 40, 50], "conversation"),
    ])
  })

  test("when off, does not go: the log would say everything twice", () => {
    measureWith({ DEBUG: undefined })
    expect([said.length, points.length]).toEqual([0, 1])
  })

  test("with nowhere to keep the metrics, the log still says them", () => {
    measureWith({ DEBUG: "1", METRICS: undefined })
    expect([said.length, points.length]).toEqual([1, 0])
  })
})

describe("the metrics", () => {
  test("a refused ticket does not show up, and each refusal counts once", async () => {
    const name = room()
    const good = await ticket(name, "user:ana")
    const others = {
      ticket: `${good.slice(0, -8)}AAAAAAAA`,
      origin: await ticket(name, "user:ana"),
      revoked: await ticket(name, "user:mal"),
    }
    expect(await refusal(name, good)).toBeNull()
    await refusal(name, good)
    await refusal(name, others.ticket)
    await refusal(name, others.origin, "https://mal.test")
    await (await kick(name, "user:mal")).text()
    await refusal(name, others.revoked)
    const outcomes = [
      "open",
      "ticket already used",
      "ticket",
      "origin",
      "revoked",
    ]
    expect(measured(name, "admit")).toEqual(
      outcomes.map((o) => point(name, "admit", o, [o === "open" ? 1 : 0])),
    )
    const out = JSON.stringify([points, said])
    for (const token of [good, ...Object.values(others)])
      expect(out).not.toContain(token.slice(-40, -8))
  })

  test("a name that is not a room's counts as unknown, without the text that someone made up", async () => {
    const names = ["a/b", ":1", "x".repeat(129), "the secret of Ana"]
    for (const name of names) await refusal(name, "x")
    const refused = points.filter((p) => p.indexes?.[0] === "admit")
    expect(refused).toEqual(
      names.map(() => ({
        indexes: ["admit"],
        blobs: ["unknown", "", env.VERSION, "ticket", ""],
        doubles: [0, 0, 0],
      })),
    )
  })

  test("a closed tab is not an error, and its exit carries the code and how long it lasted", async () => {
    const name = room()
    const tabs = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana"),
    ]
    expect(measured(name, "admit")).toEqual(
      [1, 2, 3, 4].map((n) => point(name, "admit", "open", [n])),
    )
    await wait(60)
    const [first, second, third] = tabs
    first?.ws.close(1000)
    second?.ws.close(1001)
    third?.ws.close()
    await until(() => measured(name, "left").length === 3, "three left")
    await runInDurableObject(stubOf(name), (o: DurableObject, state) => {
      const [ws] = state
        .getWebSockets()
        .filter((s) => s.readyState === WebSocket.OPEN)
      if (ws) o.webSocketError?.(ws, new Error("Network connection lost."))
    })
    const left = measured(name, "left")
    expect(left).toHaveLength(4)
    for (const code of ["1000", "1001", "1000", "1011"])
      expect(left).toContainEqual(point(name, "left", code, [1, atLeast(60)]))
    const other = said.filter((l) => !l.includes('"ev":"measure"'))
    expect(other.filter((l) => l.includes(name))).toEqual([])
  })

  test("the kick counts who left, in a single point however many they are", async () => {
    const name = room()
    for (const actor of ["user:ana", "user:ana", "user:bruno"])
      await Peer.open(name, actor)
    await (await kick(name, "user:ana")).text()
    await (await kick(name, "user:ana")).text()
    expect(measured(name, "kick")).toEqual(
      [2, 0].map((n) => point(name, "kick", "", [n])),
    )
    expect(measured(name, "left")).toEqual([
      point(name, "left", "4403", [2, atLeast(0)]),
    ])
  })

  test("the delivery carries the result, the entries, the time it took and the age of the oldest", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    api.delayMs = 40
    for (const text of ["one", "two"]) ana.say(text)
    await until(() => measured(name, "sync").length === 1, "delivered")
    expect(measured(name, "sync")).toEqual([
      point(
        name,
        "sync",
        "stored",
        [2, atLeast(40), atLeast(40)],
        "conversation",
      ),
    ])
    api.delayMs = 0
    for (const [answer, outcome] of [
      [() => new Response("", { status: 503 }), "503"],
      [
        () => {
          throw new Error("no route")
        },
        "unreachable",
      ],
      [() => Response.json({ outcome: "gap", last: 9 }), "gap"],
    ] as const) {
      api.answer = answer
      if (outcome === "503") ana.say("three")
      await until(async () => (await info(name)).seq === 3, "written")
      await expire(name)
      await until(
        () => measured(name, "sync").at(-1)?.blobs?.[3] === outcome,
        outcome,
      )
      expect(measured(name, "sync").at(-1)).toEqual(
        point(
          name,
          "sync",
          outcome,
          [1, atLeast(0), atLeast(0)],
          "conversation",
        ),
      )
    }
  })

  test("the sweep measures the connections and the age of what is missing, and an empty room measures nothing", async () => {
    const name = room()
    const tabs = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:bruno"),
    ]
    await runDurableObjectAlarm(stubOf(name))
    expect(measured(name, "gauge")).toEqual([point(name, "gauge", "", [2])])
    api.sync = "down"
    tabs[0]?.say("waiting")
    await until(async () => (await info(name)).attempts, "failed")
    points = []
    await runDurableObjectAlarm(stubOf(name))
    expect(measured(name, "gauge").at(-1)).toEqual(
      point(name, "gauge", "", [2, 0, atLeast(50)]),
    )
    api.sync = "ok"
    await expire(name)
    for (const p of tabs) p.ws.close(1000)
    await until(async () => (await info(name)).connections === 0, "empty")
    points = []
    await runDurableObjectAlarm(stubOf(name))
    expect(measured(name, "gauge")).toEqual([])
  })

  test("the load carries how many entries came back and how long it took, once per load", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    ana.say("one")
    ana.say("two")
    await until(() => api.log(name).length === 2, "delivered")
    ana.ws.close(1000)
    await until(async () => (await expire(name)).expired, "cold")
    points = []
    api.delayMs = 40
    await Promise.all([
      Peer.open(name, "user:ana"),
      Peer.open(name, "user:bruno"),
    ])
    const state = (block: Block) => internal(name, "state", { block })
    await (await state(CHAT_BLOCK)).text()
    expect(measured(name, "load")).toEqual([
      point(name, "load", "", [2, atLeast(40)], "conversation"),
    ])
    await (await state(DOC)).text()
    expect(measured(name, "load").slice(1)).toEqual([
      point(name, "load", "", [0, atLeast(40)], "doc"),
    ])
  })

  test.for<[why: string, outcome: string | null, reply: () => Response]>([
    ["the API down", "503", () => new Response("", { status: 503 })],
    ["no answer", "unreachable", () => fail("no network")],
    ["a 200 that is not a state", "200", () => Response.json({ last: "x" })],
    ["a damaged doc", "200", () => Response.json(SPOILED)],
    ["a block that does not exist", null, () => Response.json(GONE, GONE)],
  ])(
    "a load that fails counts with what came back: %s, %j",
    async ([, outcome, reply]) => {
      const name = room()
      api.on.set("state", reply)
      const res = await internal(name, "state", { block: DOC })
      await res.text()
      expect(res.status).toBe(outcome === null ? 404 : 503)
      expect(measured(name, "load")).toEqual(
        outcome === null
          ? []
          : [point(name, "load", outcome, [0, atLeast(0)], "doc")],
      )
    },
  )
})
