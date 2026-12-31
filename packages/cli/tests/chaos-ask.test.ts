import { describe, expect, test } from "vitest"
import { askOf } from "../src/chaos/ask.ts"

const room = "room"

describe("a request that is refused", () => {
  test.for<[asked: Record<string, unknown>, why: string]>([
    [{}, "the action must be one of hibernate, crash"],
    [{ do: "explode" }, 'not "explode"'],
    [{ do: "toString" }, 'not "toString"'],
    [{ do: "hibernate" }, "missing room"],
    [{ do: "crash", room: "a room" }, '"a room" is not a room name'],
    [{ do: "cool", room: 7 }, '"7" is not a room name'],
    [{ do: "alarm", room }, "lose, delay, hurry"],
    [{ do: "alarm", room, how: "delay", ms: 10 }, "must be from 1 s to 10 min"],
    [{ do: "cut", line: "ana" }, '"ana" is not a connection'],
    [{ do: "freeze", person: "ana maria" }, "is not a person"],
    [{ do: "latency" }, "missing delay"],
    [{ do: "latency", ms: -1 }, "the latency must be from 1 ms to 30 s"],
    [{ do: "latency", ms: 40_000 }, "must be from 1 ms to 30 s, not 40 s"],
    [{ do: "latency", ms: 30_040 }, "must be from 1 ms to 30 s, not 30040 ms"],
    [
      { do: "latency", ms: 9, jitter: "x" },
      "the jitter must be from 0 ms to 30 s",
    ],
    [{ do: "api" }, "status, slow, lost"],
    [{ do: "api", how: "lost", route: "sinc" }, 'not "sinc"'],
    [{ do: "api", how: "status", status: 200 }, "must be from 400 to 599"],
    [{ do: "api", how: "slow" }, "missing delay"],
    [{ do: "api", how: "slow", ms: 60_000 }, "must be from 1 ms to 50 s"],
    [{ do: "api", how: "lost", times: 0 }, "the number of times"],
    [
      { do: "freeze", for: "10s" },
      'the time limit must be from 1 ms to 24 h, not "10s"',
    ],
    [{ do: "freeze", for: 0 }, "the time limit"],
    [{ do: "freeze", for: 1.5 }, "the time limit"],
  ])("%j", ([asked, why]) => {
    expect(() => askOf(asked)).toThrow(why)
  })
})

describe("a request that is accepted", () => {
  test.for<[asked: Record<string, unknown>, ask: Record<string, unknown>]>([
    [
      { do: "hibernate", room },
      { do: "hibernate", room },
    ],
    [{ do: "deploy" }, { do: "deploy", immediate: false }],
    [
      { do: "alarm", room, how: "delay" },
      { do: "alarm", room, how: "delay", ms: 10_000 },
    ],
    [
      { do: "cut", person: "ana", for: 500 },
      { do: "cut", person: "user:ana", for: 500 },
    ],
    [
      { do: "freeze", person: "agent:echo" },
      { do: "freeze", person: "agent:echo" },
    ],
    [
      { do: "api", how: "status" },
      { do: "api", route: "*", how: "status", status: 503 },
    ],
    [
      { do: "hibernate", room, status: 503, other: true },
      { do: "hibernate", room },
    ],
  ])("%j", ([asked, ask]) => {
    expect(askOf(asked)).toEqual(ask)
  })
})
