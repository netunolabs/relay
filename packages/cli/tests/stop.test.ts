import { describe, expect, onTestFinished, test, vi } from "vitest"
import { Stop } from "../src/local/stop.ts"

test.for(["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const)(
  "a %s asks to close, and leaves time to delete what was opened",
  async (signal) => {
    const before = process.listenerCount(signal)
    const stop = new Stop()
    expect(process.emit(signal)).toBe(true)
    expect(await stop.asked).toBe(signal)
    stop.forget()
    expect(process.listenerCount(signal)).toBe(before)
  },
)

describe("a signal after the first one", () => {
  const pressed = () => {
    vi.useFakeTimers({ toFake: ["performance"] })
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation(() => undefined as never)
    const stop = new Stop()
    onTestFinished(() => {
      stop.forget()
      exit.mockRestore()
      vi.useRealTimers()
    })
    process.emit("SIGINT")
    return exit
  }

  test("is the same press when npm repeats it: the app still closes cleanly", () => {
    const exit = pressed()
    vi.advanceTimersByTime(300)
    process.emit("SIGINT")
    expect(exit).not.toHaveBeenCalled()
  })

  test("is another press when it takes longer, and exits at once", () => {
    const exit = pressed()
    vi.advanceTimersByTime(301)
    process.emit("SIGINT")
    expect(exit).toHaveBeenCalledExactlyOnceWith(130)
  })
})
