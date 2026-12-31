import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ticketFrom } from "../src/index.ts"

const GRANT = {
  ...{ ticket: "t", url: "wss://relay.acme.com", room: "room" },
  level: "write",
}
const ask = { room: "room", signal: new AbortController().signal }
const fetched = vi.fn(async (_url: string, _init: RequestInit) =>
  Response.json(GRANT),
)

beforeEach(() => {
  fetched.mockClear()
  vi.stubGlobal("fetch", fetched)
})

afterEach(() => vi.unstubAllGlobals())

test("asks the app's route, with the room and who the tab thinks is signed in", async () => {
  const ticket = ticketFrom("/api/relay/ticket", "user:42")
  expect(await ticket(ask)).toEqual(GRANT)
  const [[url, init] = []] = fetched.mock.calls
  expect(url).toBe("/api/relay/ticket")
  expect(init).toMatchObject({ method: "POST", signal: ask.signal })
  expect(JSON.parse(String(init?.body))).toEqual({
    ...{ room: "room", person: "user:42" },
  })
})

test("brings the app's headers, without losing the body's or the method", async () => {
  const init = {
    ...{ method: "GET", credentials: "include" as const },
    headers: { authorization: "Bearer x", "content-type": "text/plain" },
  }
  await ticketFrom("/ticket", "user:42", init)(ask)
  const [[, sent] = []] = fetched.mock.calls
  expect(sent).toMatchObject({ method: "POST", credentials: "include" })
  expect(Object.fromEntries(sent?.headers as Headers)).toEqual({
    ...{ authorization: "Bearer x", "content-type": "application/json" },
  })
})

test("the server's refusal arrives with its code and its wait", async () => {
  const headers = { "retry-after": "2" }
  fetched.mockResolvedValueOnce(
    Response.json({ code: "not_found" }, { status: 404, headers }),
  )
  await expect(ticketFrom("/ticket", "user:42")(ask)).rejects.toMatchObject({
    ...{ name: "Error", code: "not_found", retryAfterMs: 2000 },
  })
})
