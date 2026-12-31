import { describe, expect, test } from "vitest"
import { steady } from "../../src/cloud/smoke/steady.ts"

/** Waits with a fake clock, and returns the second in which it ended. */
async function wait(isRight: (second: number) => boolean) {
  let now = 0
  const time = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms
    },
  }
  const read = async () => (isRight(now / 1_000) ? null : "the old version")
  await steady("the new version", read, { calm: 30_000, limit: 120_000, time })
  return now / 1_000
}

describe("waiting for a deploy to reach everywhere", () => {
  test("a wrong answer starts the count over", async () => {
    expect(await wait(() => true)).toBe(30)
    expect(await wait((second) => second !== 20)).toBe(51)
  })

  test("a right answer near the limit still gets the whole calm period", async () => {
    expect(await wait((second) => second >= 119)).toBe(149)
  })

  test("past the limit, one wrong answer ends the wait", async () => {
    const late = /did not arrive in time: the new version .*the old version/
    await expect(wait(() => false)).rejects.toThrow(late)
    const again = wait((second) => second >= 100 && second !== 125)
    await expect(again).rejects.toThrow(late)
  })
})
