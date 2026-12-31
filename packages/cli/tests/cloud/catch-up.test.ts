import { expect, onTestFinished, test, vi } from "vitest"
import { askKeys } from "../../src/cloud/catch-up.ts"
import { savedKeys } from "../../src/local/keys.ts"
import { startIn } from "../running.ts"
import { temporary } from "../temporary.ts"
import { fakeRelay } from "./fake-relay.ts"

const SECRET = "s".repeat(43)
const OTHER = "o".repeat(43)

test("a real relay answers with the keys it accepts", {
  timeout: 60_000,
}, async () => {
  const root = temporary()
  const running = await startIn(root)
  onTestFinished(() => void running.stop())
  const { key, secret } = savedKeys(root)
  const known = { is: "known", kids: [key.kid], url: running.url }
  expect(await askKeys(running.url, secret)).toEqual(known)
  expect(await askKeys(running.url, OTHER)).toEqual({ is: "stranger" })
})

test("while the secret changes, tries both before it says that this is another relay", async () => {
  const { url } = await fakeRelay({ kids: ["k1"], secret: SECRET })
  const known = { is: "known", kids: ["k1"], url: null }
  expect(await askKeys(url, `${OTHER}, ${SECRET}`)).toEqual(known)
  expect(await askKeys(url, `${OTHER},${OTHER}`)).toEqual({ is: "stranger" })
})

test.for<[ahead: number, why: string]>([
  [-65_000, "65 s ahead"],
  [180_000, "3 minutes behind"],
  // With this gap the call would still be valid, but a refusal does not prove a wrong secret.
  [-45_000, "45 s ahead"],
])("cannot tell when its clock is %d ms ahead", async ([ahead, why]) => {
  // `Date` only has seconds: with the time stopped on a whole second, the sum is exact.
  vi.useFakeTimers({ toFake: ["Date"], now: 1_800_000_000_000 })
  onTestFinished(() => void vi.useRealTimers())
  const { url } = await fakeRelay({ kids: ["k1"], secret: SECRET, ahead })
  expect(await askKeys(url, OTHER)).toEqual({
    ...{ is: "unknown", why: `the clock of this computer is ${why}` },
  })
})

const refused = (code: string, status: number, more = {}) =>
  Response.json({ code, ...more }, { status })

test.for<[what: string, answer: () => Response, why: RegExp]>([
  [
    "an older relay",
    () => refused("not_found", 404),
    /does not answer this yet/,
  ],
  [
    "one without the secret",
    () => refused("misconfigured", 500, { name: "INTERNAL_SECRET" }),
    /its INTERNAL_SECRET is missing/,
  ],
  ["one that refuses", () => refused("limited", 429), /answered limited/],
  ["a page", () => new Response("<html>"), /is not a relay \(200\)/],
  // A 401 from something in front of it says nothing about the keys.
  ["another door", () => refused("login", 401), /answered login/],
])("%s does not mean that the key is another one", async ([, answer, why]) => {
  const { url } = await fakeRelay({ kids: [], secret: SECRET, answer })
  expect(await askKeys(url, SECRET)).toEqual({
    ...{ is: "unknown", why: expect.stringMatching(why) },
  })
})

test("one that accepts the connection and goes silent does not hang the command", async () => {
  const { timeout } = AbortSignal
  const spy = vi.spyOn(AbortSignal, "timeout")
  onTestFinished(() => spy.mockRestore())
  spy.mockImplementation((ms) => timeout.call(AbortSignal, ms / 100))
  const answer = () => new Promise<Response>(() => {})
  const { url } = await fakeRelay({ kids: [], secret: SECRET, answer })
  expect(await askKeys(url, SECRET)).toEqual({
    ...{ is: "unknown", why: "it did not answer in 10 s" },
  })
})

test("nor does a URL where nothing answers", async () => {
  expect(await askKeys("http://127.0.0.1:9", SECRET)).toMatchObject({
    is: "unknown",
  })
})
