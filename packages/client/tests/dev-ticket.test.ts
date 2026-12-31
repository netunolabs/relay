import { afterEach, beforeEach, expect, test, vi } from "vitest"

const URL_HERE = "http://127.0.0.1:8790"
const GRANT = {
  ...{ ticket: "t", url: "ws://127.0.0.1:8790", room: "room" },
  level: "write",
}
const ask = { room: "room", signal: new AbortController().signal }

const fetched = vi.fn(async (_door: URL, _init: RequestInit) =>
  Response.json(GRANT),
)
const bodies = () =>
  fetched.mock.calls.map(([, { body }]) => JSON.parse(String(body)))

/** The module as a tab loads it: its memory starts empty. */
async function tab() {
  vi.resetModules()
  return (await import("../src/index.ts")).devTicket
}

/** A tab's `sessionStorage`, which survives a page reload. */
function storage() {
  const kept = new Map<string, string>()
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  })
}

beforeEach(() => {
  fetched.mockClear()
  vi.stubGlobal("fetch", fetched)
  storage()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("asks `relay start` for the ticket, with the chosen person", async () => {
  const devTicket = await tab()
  const ticket = devTicket(URL_HERE, { user: "ana-maria", name: "Ana" })
  expect(ticket.person).toBe("user:ana-maria")
  expect(await ticket(ask)).toEqual(GRANT)
  const [[door, init] = []] = fetched.mock.calls
  expect(String(door)).toBe(`${URL_HERE}/_dev/ticket`)
  expect(init).toMatchObject({ method: "POST", signal: ask.signal })
  expect(bodies()).toEqual([{ room: "room", user: "ana-maria", name: "Ana" }])
})

test("without a name, the chosen person's id counts", async () => {
  const devTicket = await tab()
  await devTicket(URL_HERE, { user: "ana-maria" })(ask)
  expect(bodies()).toMatchObject([{ user: "ana-maria", name: "ana-maria" }])
})

test("the chosen level goes in the request, to see the screen of a read-only person", async () => {
  const devTicket = await tab()
  await devTicket(URL_HERE, { user: "ana", level: "read" })(ask)
  expect(bodies()).toMatchObject([{ user: "ana", level: "read" }])
})

test("reloading the page brings the same person, and another tab is another one", async () => {
  const before = (await tab())(URL_HERE)
  const after = (await tab())(URL_HERE)
  expect(after.person).toBe(before.person)
  storage()
  const other = (await tab())(URL_HERE)
  expect(other.person).not.toBe(before.person)
  await other(ask)
  const [{ user, name }] = bodies()
  expect(other.person).toBe(`user:${user}`)
  expect(user).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  expect(user.startsWith(`${name}-`)).toBe(true)
})

test.each([
  ["outside the browser", () => vi.stubGlobal("sessionStorage", undefined)],
  [
    "with `sessionStorage` blocked",
    () =>
      vi.spyOn(globalThis, "sessionStorage", "get").mockImplementation(() => {
        throw new Error("SecurityError")
      }),
  ],
])("%s, the person is the same while the process lives", async (_, bar) => {
  bar()
  const devTicket = await tab()
  const { person } = devTicket(URL_HERE)
  expect(person).toMatch(/^user:/)
  expect(devTicket(URL_HERE).person).toBe(person)
})

test.each([
  ...["http://localhost:8790", "http://[::1]:8790"],
  "http://relay.localhost:8790",
])("accepts %s", async (url) => {
  expect((await tab())(url).person).toMatch(/^user:/)
})

test.each([
  "https://relay.acme.com",
  "http://127.0.0.1.acme.com",
  "http://192.168.0.10:8790",
  "127.0.0.1:8790",
  "",
])("throws at once with a relay from outside: %s", async (url) => {
  const devTicket = await tab()
  expect(() => devTicket(url)).toThrow(/only works with `relay start`/)
  expect(fetched).not.toHaveBeenCalled()
})

test("throws at once on a page that is live, even with the local URL", async () => {
  const devTicket = await tab()
  vi.stubGlobal("location", { href: "https://app.acme.com/room" })
  expect(() => devTicket(URL_HERE)).toThrow(/app\.acme\.com/)
  vi.stubGlobal("location", { href: "http://acme.localhost:5173/" })
  expect(() => devTicket(URL_HERE)).not.toThrow()
})

test("a `user` that is not a valid name throws, instead of trying forever", async () => {
  const devTicket = await tab()
  expect(() => devTicket(URL_HERE, { user: "ana maria" })).toThrow(/ana maria/)
})

test("a refusal becomes a TicketError, and says in the console what to fix", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {})
  const ticket = (await tab())(URL_HERE)
  const body = {
    code: "bad_request",
    message: "`room` must start with a letter",
  }
  fetched.mockResolvedValueOnce(Response.json(body, { status: 400 }))
  await expect(ticket(ask)).rejects.toMatchObject({ code: "bad_request" })
  expect(said).toHaveBeenCalledWith("relay: `room` must start with a letter")
  fetched.mockResolvedValueOnce(new Response("<html>", { status: 404 }))
  await expect(ticket(ask)).rejects.toMatchObject({ code: "http_404" })
  expect(said).toHaveBeenCalledTimes(1)
})
