import { afterEach, describe, expect, test, vi } from "vitest"
import { ticketError } from "../src/index.ts"

afterEach(() => {
  vi.useRealTimers()
})

describe("the refusal from the API", () => {
  const errorOf = (body: string, status: number, after?: string) =>
    ticketError(
      new Response(body, {
        status,
        ...(after === undefined ? {} : { headers: { "retry-after": after } }),
      }),
    )
  const waitOf = async (after?: string) =>
    (await errorOf("{}", 429, after)).retryAfterMs

  test("understands seconds and a date, and never waits more than five minutes", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-22T12:00:00Z") })
    expect(await waitOf("3")).toBe(3_000)
    expect(await waitOf("Tue, 22 Dec 2026 12:01:00 GMT")).toBe(60_000)
    expect(await waitOf("Tue, 22 Dec 2026 13:00:00 GMT")).toBe(300_000)
    expect(await waitOf("86400")).toBe(300_000)
    for (const none of ["Tue, 22 Dec 2026 11:00:00 GMT", "nothing", "-5", ""])
      expect(await waitOf(none)).toBe(0)
    expect(await waitOf()).toBe(0)
  })

  test("brings the code from the body, or the status when there is none", async () => {
    expect((await errorOf('{"code":"not_found"}', 404)).code).toBe("not_found")
    for (const body of ["null", "<html>", '{"code":7}', ""])
      expect((await errorOf(body, 502)).code).toBe("http_502")
  })
})
