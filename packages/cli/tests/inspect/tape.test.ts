import { expect, test } from "vitest"
import { Kept, Tape } from "../../src/inspect/tape.ts"

test("on a tape that is full and turning, the bodies stay within the limit", () => {
  const tape = new Tape<{ n: number; body: Kept }>(5, 300, ({ body }) => [body])
  for (let i = 0; i < 50; i++)
    tape.add((n) => ({ n, body: Kept.of(Buffer.alloc(100)) }))
  const held = tape.since(0).map(({ body }) => body.held)
  expect(held).toEqual([0, 0, 100, 100, 100])
})
