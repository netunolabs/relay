import { verifyTicket } from "@netunolabs/relay-contract/ticket"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  createTicketHandler,
  type Level,
  type TicketHandlerOptions,
  type Visitor,
} from "../src/index.ts"
import { FakeRelay, KEY, ROOM } from "./fake-relay.ts"
import { answerOf, relay } from "./peer.ts"

const JWKS = JSON.stringify({ keys: [KEY.publicJwk] })
const ANA = { person: "user:ana", name: "Ana", session: "s1" }
const BIA = { person: "user:bia", name: "Bia", session: "s2" }

type Options = TicketHandlerOptions<Visitor>

/** An app where Ana writes everywhere, with whatever the test changes. */
function appWith(change: object = {}) {
  const steps: string[] = []
  const step =
    <T>(name: string, value: T) =>
    () => {
      steps.push(name)
      return value
    }
  const handler = createTicketHandler({
    ...{ relay, kicks: "rooms" },
    authenticate: step("authenticate", ANA),
    note: step("note", undefined),
    now: step("now", Date.now()),
    levelOf: step<Level>("levelOf", "write"),
    ...change,
  } as Options)
  return { handler, steps }
}

const asking = (body: unknown = { room: ROOM, person: ANA.person }) =>
  new Request("https://api.test/ticket", {
    ...{ method: "POST", body: JSON.stringify(body) },
  })

const claimsIn = async (response: Response, aud = "https://relay.test") => {
  const { ticket } = (await response.json()) as { ticket: string }
  return { ticket, claims: await verifyTicket(ticket, JWKS, aud) }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("the request for a ticket", () => {
  test("notes the room, takes the time, and only then reads the session and the permission", async () => {
    const now = Date.now()
    const { handler, steps } = appWith({
      ...{ editorVersion: 3 },
      now: () => {
        steps.push("now")
        return now
      },
    })
    const response = await handler(asking())
    expect(response.status).toBe(200)
    const { claims } = await claimsIn(response)
    expect(claims).toMatchObject({
      ...{ sub: "user:ana", sid: "s1", name: "Ana", room: ROOM },
      ...{ level: "write", editor: 3, iat: now },
    })
    const reading = ["authenticate", "note", "now", "authenticate", "levelOf"]
    expect(steps).toEqual(reading)
  })

  test("gives the app whoever it authenticated, with what it added", async () => {
    const seen: unknown[] = []
    const ana = { ...ANA, workspace: "w1" }
    const handler = createTicketHandler({
      ...{ relay, kicks: "rooms", now: Date.now },
      authenticate: async (request) =>
        request.headers.get("cookie") === "ana" ? ana : null,
      note: async (visitor, room) => seen.push([visitor.workspace, room]),
      levelOf: async ({ workspace }, room): Promise<Level> => {
        seen.push([workspace, room])
        return "read"
      },
    })
    const request = asking()
    request.headers.set("cookie", "ana")
    expect((await handler(request)).status).toBe(200)
    expect(seen).toEqual([
      ["w1", ROOM],
      ["w1", ROOM],
    ])
    expect((await handler(asking())).status).toBe(401)
  })

  test("from someone without a session in the app gets no `sid`", async () => {
    const { session: _, ...ana } = ANA
    const { handler } = appWith({ authenticate: () => ana })
    const { claims } = await claimsIn(await handler(asking()))
    expect(claims).toMatchObject({ sub: "user:ana" })
    expect(claims).not.toHaveProperty("sid")
  })
})

interface Refused {
  of: string
  change?: object
  body?: unknown
  answer: [number, string]
  /** What ran of the app up to that point. */
  steps: string[]
}

const NOBODY = () => null
const GOOD = { room: ROOM, person: ANA.person }

const REFUSED: Refused[] = [
  {
    of: "for someone who did not sign in",
    change: { authenticate: NOBODY },
    ...{ answer: [401, "unauthenticated"], steps: [] },
  },
  {
    of: "for a room that they cannot open, or that does not exist",
    change: { levelOf: NOBODY },
    answer: [404, "not_found"],
    steps: ["authenticate", "note", "now", "authenticate"],
  },
  {
    of: "for the tab of another person, even in a room that does not exist",
    change: { levelOf: NOBODY },
    body: { ...GOOD, person: BIA.person },
    ...{ answer: [409, "conflict"], steps: ["authenticate"] },
  },
  {
    of: "for the tab of another person, even with a malformed room",
    body: { room: "not a room", person: BIA.person },
    ...{ answer: [409, "conflict"], steps: ["authenticate"] },
  },
  {
    of: "for a name that is not a room name",
    body: { ...GOOD, room: "not a room" },
    ...{ answer: [400, "validation"], steps: ["authenticate"] },
  },
  {
    of: "for a body without the person",
    body: { room: ROOM },
    ...{ answer: [400, "validation"], steps: [] },
  },
  {
    of: "for a body that is not an object",
    body: "hi",
    ...{ answer: [400, "validation"], steps: [] },
  },
  {
    of: "for a body that is too large",
    body: { ...GOOD, x: "a".repeat(16_000) },
    ...{ answer: [400, "validation"], steps: [] },
  },
]

describe("the refusal of a ticket", () => {
  test.each(REFUSED)("$of", async ({ change, body, answer, steps }) => {
    const app = appWith(change)
    const [status, code] = answer
    const got = await answerOf(app.handler(asking(body)))
    expect(got).toEqual([status, { code }])
    expect(app.steps).toEqual(steps)
  })

  test("comes for a GET, which issues nothing", async () => {
    const { handler, steps } = appWith()
    const request = new Request("https://api.test/ticket")
    expect(await answerOf(handler(request))).toEqual([
      ...[405, { code: "bad_method" }],
    ])
    expect(steps).toEqual([])
  })

  test.each<[string, Visitor | null, number, string]>([
    ["signed out", null, 401, "unauthenticated"],
    ["switched accounts", BIA, 409, "conflict"],
  ])(
    "comes for someone who %s in the middle of the request",
    async (_name, ...then) => {
      const [visitor, status, code] = then
      const authenticate = vi.fn().mockReturnValueOnce(ANA)
      authenticate.mockReturnValue(visitor)
      const { handler, steps } = appWith({ authenticate })
      expect(await answerOf(handler(asking()))).toEqual([status, { code }])
      expect(steps).not.toContain("levelOf")
    },
  )

  test.each(["authenticate", "note", "now", "levelOf"])(
    "is a 500 for an error in the app's `%s`, whose message stays in the log",
    async (step) => {
      const log = vi.spyOn(console, "error").mockReturnValue()
      const error = new Error("password postgres://ana:123@database")
      const { handler } = appWith({
        [step]: () => {
          throw error
        },
      })
      const answer = await answerOf(handler(asking()))
      expect(answer).toEqual([500, { code: "internal" }])
      expect(log).toHaveBeenCalledExactlyOnceWith(error)
    },
  )

  test.each([
    ["authenticate", 404],
    ["note", 500],
    ["levelOf", 403],
  ])(
    "does not show the tab the answer of a service of the app, thrown in `%s`",
    async (step, status) => {
      const log = vi.spyOn(console, "error").mockReturnValue()
      const said = Response.json({ code: "not_found" }, { status })
      const { handler } = appWith({
        [step]: () => {
          throw said
        },
      })
      const answer = await answerOf(handler(asking()))
      expect(answer).toEqual([500, { code: "internal" }])
      expect(log).toHaveBeenCalledExactlyOnceWith(said)
    },
  )
})

test.each([
  ["note", {}],
  ["levelOf", { kicks: "everywhere", note: undefined }],
])(
  "someone who asks too often hears the 429 that `%s` threw, with its time to wait",
  async (step, change) => {
    const headers = { "retry-after": "30" }
    const { handler } = appWith({
      ...change,
      [step]: () => {
        throw Response.json({ code: "limited" }, { status: 429, headers })
      },
    })
    const response = await handler(asking())
    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBe("30")
  },
)

describe("the race with a kick", () => {
  test("to someone who loses access after the time is taken gives one that does not open", async () => {
    const fake = await FakeRelay.open()
    const relay = fake.client()
    const rooms: string[] = []
    const { handler } = appWith({
      relay,
      note: (_who: unknown, room: string) => rooms.push(room),
      now: () => Date.now(),
      // The permission is read, and only then do they lose it.
      levelOf: async () => {
        await relay.kick({ who: [ANA.person], rooms, at: Date.now() })
        return "write"
      },
    })
    const { ticket, claims } = await claimsIn(await handler(asking()), fake.url)
    expect(claims).toMatchObject({ sub: "user:ana" })
    expect(await fake.knock(ticket)).toBe("kicked")
  })
})

describe("how the app calls `kick`", () => {
  const authenticate = () => ANA
  const levelOf = () => "write" as const
  const door = { relay, authenticate, levelOf }
  const make = (change: object) => () => {
    const options: object = { ...door, ...change }
    return createTicketHandler(options as Options)
  }

  test("must be said, or the handler is not even created", () => {
    expect(make({})).toThrow("`kicks`")
    expect(make({ kicks: "room" })).toThrow("`kicks`")
  })

  test("by rooms, a missing `note` or `now` is an error at once", () => {
    const now = () => Date.now()
    expect(make({ kicks: "rooms", now })).toThrow("`note`")
    expect(make({ kicks: "rooms", note: () => {} })).toThrow("`now`")
    expect(make({ kicks: "rooms", note: () => {}, now })).not.toThrow()
  })

  test("by the index of the relay, nobody would read `note`", async () => {
    expect(make({ kicks: "everywhere", note: () => {} })).toThrow("`note`")
    const before = Date.now()
    const response = await make({ kicks: "everywhere" })()(asking())
    const { claims } = await claimsIn(response)
    expect(claims?.iat).toBeGreaterThanOrEqual(before)
  })

  test("is required by the types too", () => {
    // @ts-expect-error `kicks` is missing
    const unsaid = () => createTicketHandler(door)
    const kicks = "rooms"
    // @ts-expect-error `note` and `now` are missing
    const half = () => createTicketHandler({ ...door, kicks })
    for (const create of [unsaid, half]) expect(create).toThrow()
  })
})
