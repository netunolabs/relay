import { expect, it } from "vitest"

import {
  asSentence,
  formatAgo,
  formatBytes,
  formatMany,
  formatMs,
  formatWhen,
  shortName,
  whenSaid,
} from "../src/parts/format.ts"

it.each([
  [0.4, "0.4 ms"],
  [999, "999 ms"],
  [1_500, "1.5 s"],
  [119_900, "2 min"],
  [312_000, "5 min 12 s"],
])("%d ms becomes %s", (ms, text) => expect(formatMs(ms)).toBe(text))

it.each([
  [999, "999 B"],
  [1_210, "1.2 kB"],
  [2_300_000, "2.3 MB"],
])("%i bytes become %s", (bytes, text) => expect(formatBytes(bytes)).toBe(text))

it.each([
  [400, "now"],
  [59_000, "59 s ago"],
  [180_000, "3 min ago"],
  [86_400_000, "1 day ago"],
])("%i ms back is %s", (ago, text) =>
  expect(formatAgo(1_000_000_000 - ago, 1_000_000_000)).toBe(text),
)

it("says the day only when it is not today", () => {
  const at = new Date(2026, 11, 25, 7, 4, 1).getTime()
  const later = new Date(2026, 11, 26, 9).getTime()
  expect(formatWhen(at, at + 1_000)).toBe("07:04:01")
  expect(formatWhen(at, later)).toBe("Dec 25 07:04:01")
  expect(whenSaid(at, at + 1_000)).toBe("at 07:04:01")
  expect(whenSaid(at, later)).toBe("on Dec 25 at 07:04:01")
})

it("agrees with the number", () => {
  expect(formatMany(1, "tab", "tabs")).toBe("1 tab")
  expect(formatMany(1_200, "tab", "tabs")).toBe("1,200 tabs")
})

it("starts a sentence with a capital, and leaves the name of a room as it is", () => {
  expect(asSentence("the room hibernated")).toBe("The room hibernated")
  expect(asSentence("doc:plan does not exist")).toBe("doc:plan does not exist")
  expect(asSentence("")).toBe("")
})

it("drops the prefix of a person, and keeps the one of an agent", () => {
  expect(shortName("user:ana")).toBe("ana")
  expect(shortName("agent:echo")).toBe("agent:echo")
})
