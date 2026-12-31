import { describe, expect, onTestFinished, test, vi } from "vitest"
import { sayOf, teller } from "../src/local/logs.ts"
import { Recent } from "../src/local/recent.ts"

const say = (level: string, fields: object) =>
  sayOf({ level, message: JSON.stringify(fields) })

describe("what `start` prints from the log", () => {
  test("a room that stopped delivering, with the reason", () => {
    const said = say("error", {
      ...{ ev: "outbox-stopped", room: "room", block: "doc" },
      detail: "the API refused it",
    })
    expect(said).toBe("room room stopped delivering doc: the API refused it")
  })

  test("a room that is late", () => {
    const said = say("warn", {
      ...{ ev: "outbox-late", room: "room", block: "doc" },
      ...{ age: 180_000, reason: "status 500" },
    })
    expect(said).toContain("3 min: status 500")
  })

  test("a setting that was left out", () => {
    const said = say("warn", { ev: "settings-ignored", names: ["LIMITS"] })
    expect(said).toContain("LIMITS")
  })

  test("an error it does not know, with everything it carried", () => {
    const said = say("error", { ev: "sweep-failed", room: "room", detail: "x" })
    expect(said).toBe('error in room room: sweep-failed {"detail":"x"}')
    expect(sayOf({ level: "error", message: "Uncaught" })).toBe("Uncaught")
  })

  test("not an API that is down: the outbound side reports that", () => {
    const load = (error: string) =>
      say("error", { ev: "load-failed", room: "room", block: "doc", error })
    const moved = "state 307: the relay does not follow redirects"
    for (const error of ["state 401", "state 502", moved])
      expect(load(`Error: ${error}`), error).toBeNull()
    // A `timeout` can also be an answer that started well and never ended.
    for (const error of ["state 403", "disk is full", "timeout"])
      expect(load(`Error: ${error}`)).toContain(error)
  })

  test("not a crash that someone provoked", () => {
    const fall = (action: string) =>
      say("error", { ev: "call-failed", room: "room", action, error: "x" })
    expect(fall("abort")).toBeNull()
    expect(fall("info")).toContain("call-failed")
  })

  test("the same line, once a minute", () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const recent = new Recent()
    const isNew = (line: string) => recent.isNew(line)
    expect(["a", "b", "a"].map(isNew)).toEqual([true, true, false])
    vi.advanceTimersByTime(60_000)
    expect(isNew("a")).toBe(true)
    recent.forget()
    expect(isNew("a")).toBe(true)
  })

  test("every question an agent did not answer, even when the line is the same", () => {
    const tell = teller()
    const failed = { ev: "turn-failed", room: "room", agent: "agent:bot" }
    const late = { ev: "load-failed", room: "room", error: "Error: timeout" }
    const told = [failed, failed, late, late].map((fields) =>
      tell({ level: "error", message: JSON.stringify(fields) }),
    )
    expect(told.map(Boolean)).toEqual([true, true, true, false])
  })

  test("no metrics and no retries", () => {
    expect(say("log", { ev: "metrics", messages: 3 })).toBeNull()
    expect(say("warn", { ev: "outbox-retry", room: "room" })).toBeNull()
    expect(sayOf({ level: "info", message: "hello" })).toBeNull()
  })
})
