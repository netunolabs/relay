import { describe, expect, test } from "vitest"
import { Meter } from "../src/room/meter.ts"

const T = 1_800_000_000_000
const product = () => new Meter({ messages: 60, bytes: 100_000 })

function flood(m: Meter, at: number, bytes = 30, max = 1_000) {
  let passed = 0
  while (passed < max && m.take("user:ana", bytes, at) === null) passed++
  return passed
}

describe("the bucket of messages", () => {
  test("holding a key for 60 s, with the cursor along, never hits the limit", () => {
    const m = product()
    const every = (perSecond: number) =>
      Array.from({ length: perSecond * 60 }, (_, i) => (i * 1_000) / perSecond)
    const sends = [...every(30), ...every(12)].sort((a, b) => a - b)
    const over = sends
      .map((at) => m.take("user:ana", 200, T + Math.round(at)))
      .filter(Boolean)
    expect(over).toEqual([])
  })

  test("a burst of 300 passes, the 301st does not, and another person does not feel it", () => {
    const m = product()
    expect(flood(m, T)).toBe(300)
    expect(m.take("user:ana", 30, T)).toBe("messages")
    expect(m.take("user:bruno", 30, T)).toBeNull()
  })

  test("the balance comes back with time, and never goes over the burst", () => {
    const m = product()
    flood(m, T)
    expect(flood(m, T + 1_000)).toBe(60)
    expect(flood(m, T + 1_500)).toBe(30)
    expect(flood(m, T + 3_600_000)).toBe(300)
  })

  test("a refused one does not spend a message: whoever insists is not locked out", () => {
    const m = product()
    flood(m, T)
    for (let i = 0; i < 1_000; i++) m.take("user:ana", 30, T)
    expect(flood(m, T + 1_000)).toBe(60)
  })
})

describe("the bucket of volume", () => {
  test("8 MB pass, and the next byte does not", () => {
    const m = product()
    expect(m.take("user:ana", 8_000_000, T)).toBeNull()
    expect(m.take("user:ana", 1, T)).toBe("bytes")
    expect(m.take("user:ana", 100_000, T + 1_000)).toBeNull()
    expect(product().take("user:ana", 8_000_001, T)).toBe("bytes")
  })

  test("one that does not fit does not spend what is left", () => {
    const m = product()
    expect(m.take("user:ana", 8_000_001, T)).toBe("bytes")
    expect(m.take("user:ana", 8_000_000, T)).toBeNull()
  })

  test("a message ignored because of the pace also counts in the volume", () => {
    const m = product()
    const answers = Array.from({ length: 1_000 }, () =>
      m.take("user:mal", 10_000, T),
    )
    const count = (a: string | null) => answers.filter((x) => x === a).length
    expect([count(null), count("messages"), count("bytes")]).toEqual([
      300, 500, 200,
    ])
    expect(answers.at(-1)).toBe("bytes")
  })

  test("a tiny message counts as 256 bytes", () => {
    const [small, m] = [{ messages: 1_000, bytes: 32 }, product()]
    for (const [bytes, passed] of [
      [0, 10],
      [3, 10],
      [256, 10],
      [257, 9],
    ] as const)
      expect(flood(new Meter(small), T, bytes), `${bytes}`).toBe(passed)
    let sent = 0
    while (sent < 100_000 && m.take("user:mal", 3, T + sent / 6) !== "bytes")
      sent++
    expect(sent).toBeLessThan(40_000)
  })
})

describe("what is charged after it is done", () => {
  test("whoever owes waits for the whole debt, and another person does not feel it", () => {
    const m = product()
    m.owe("user:mal", 9_000_000, T)
    expect(m.take("user:mal", 30, T + 9_000)).toBe("bytes")
    expect(m.take("user:mal", 30, T + 11_000)).toBeNull()
    expect(m.take("user:bruno", 30, T)).toBeNull()
  })

  test("ordinary work does not push anyone off the pace", () => {
    const m = product()
    const over = Array.from({ length: 1_800 }, (_, i) => {
      m.owe("user:ana", 100, T + i * 33)
      return m.take("user:ana", 200, T + i * 33)
    }).filter(Boolean)
    expect(over).toEqual([])
  })
})

test("a clock that goes backwards does not lock anyone or give more than one burst", () => {
  const m = product()
  flood(m, T)
  expect(m.take("user:ana", 30, T - 60_000)).toBe("messages")
  expect(flood(m, T - 59_000)).toBe(60)
  expect(flood(m, T)).toBeLessThanOrEqual(300)
  expect(m.take("user:ana", Number.NaN, T + 1_000)).toBeNull()
})
