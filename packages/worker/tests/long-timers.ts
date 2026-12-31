import { onTestFinished, vi } from "vitest"
import { inside } from "./harness.ts"

const LONG_MS = 1_000

interface Timer {
  at: number
  ring: () => void
}

/**
 * Until the test ends, timers and pauses of a second or more only pass when it says so. The short
 * ones run by themselves.
 */
export function holdLongTimers() {
  /** For how long each one was set, in order. */
  const timeouts: number[] = []
  const pauses: number[] = []
  const held = new Map<number, Timer>()
  let [now, last] = [0, 0]
  const hold = (ms: number, ring: () => void) => {
    // Negative: no real timer has the same number.
    held.set(--last, { at: now + ms, ring })
    return last
  }

  const set = setTimeout.bind(globalThis)
  const clear = clearTimeout.bind(globalThis)
  const wait = scheduler.wait.bind(scheduler)
  const spies = [
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: (...args: unknown[]) => void,
      ms = 0,
      ...args: unknown[]
    ) => {
      if (ms < LONG_MS) return set(run, ms, ...args)
      timeouts.push(ms)
      return hold(ms, () => run(...args))
    }) as typeof setTimeout),
    vi.spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
      if (!held.delete(Number(id))) clear(id)
    }),
    vi.spyOn(scheduler, "wait").mockImplementation((ms, options) => {
      const signal = options?.signal
      // One already cut ends at once: it may be of a room that another test left behind.
      if (ms < LONG_MS || signal?.aborted) return wait(ms, options)
      pauses.push(ms)
      return new Promise((resolve, reject) => {
        const id = hold(ms, resolve)
        signal?.addEventListener("abort", () => {
          held.delete(id)
          reject(signal.reason)
        })
      })
    }),
  ]
  /** The timers run by themselves again, and the ones held never ring. */
  const release = () => {
    for (const spy of spies) spy.mockRestore()
  }
  onTestFinished(release)

  /** This much time passes, in a room or, without one, in the test itself. */
  async function pass(ms: number, room?: string) {
    const end = now + ms
    for (;;) {
      const [next] = [...held]
        .filter(([, { at }]) => at <= end)
        .sort(([, a], [, b]) => a.at - b.at)
      if (!next) break
      const [id, { at, ring }] = next
      held.delete(id)
      now = at
      // Rung in the test's context, the room could not save.
      if (room) await inside(room, ring)
      else ring()
      await wait(0)
    }
    now = end
  }

  return { timeouts, pauses, pass, release }
}

export type LongTimers = ReturnType<typeof holdLongTimers>

/**
 * For how long each timer of more than a second that rings from now on was set. One that the room
 * forgot to cancel keeps it awake until then.
 */
export function longRings(): number[] {
  const rang: number[] = []
  const set = setTimeout.bind(globalThis)
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    run: (...args: unknown[]) => void,
    ms = 0,
    ...args: unknown[]
  ) =>
    set(() => {
      if (ms > LONG_MS) rang.push(ms)
      run(...args)
    }, ms)) as typeof setTimeout)
  onTestFinished(() => spy.mockRestore())
  return rang
}
