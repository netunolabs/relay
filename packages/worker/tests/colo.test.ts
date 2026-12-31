import { afterEach, expect, test, vi } from "vitest"
import { infoOf, room } from "./harness.ts"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  vi.restoreAllMocks()
})

/** Swaps the network of the room, and counts how many times the room used it. */
function network(answer: (signal: AbortSignal | null) => Promise<Response>) {
  const asked: string[] = []
  globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
    asked.push(new Request(input).url)
    return answer(init?.signal ?? null)
  }) as typeof fetch
  return asked
}

test("the room asks only once which city it is in", async () => {
  const asked = network(async () => new Response("fl=1\ncolo=GRU\nip=::1\n"))
  const name = room()
  for (let i = 0; i < 3; i++)
    expect(await infoOf(name)).toMatchObject({ colo: "GRU" })
  expect(asked).toEqual(["https://www.cloudflare.com/cdn-cgi/trace"])
})

test("a network that does not answer does not hold up what is known about the room", async () => {
  network(
    (signal) =>
      new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason))
      }),
  )
  const timers = vi.spyOn(globalThis, "setTimeout")
  expect(await infoOf(room())).toMatchObject({ colo: null, blocks: {} })
  const longest = Math.max(...timers.mock.calls.map(([, ms = 0]) => ms))
  expect(longest).toBeGreaterThan(500)
  expect(longest).toBeLessThan(5_000)
})
