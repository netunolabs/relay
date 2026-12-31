import { afterEach, describe, expect, test, vi } from "vitest"
import { configOf } from "../src/config.ts"
import type { Env } from "../src/env.ts"
import { DEFAULT_LIMITS, limitsOf } from "../src/limits.ts"
import { isMode } from "../src/modes.ts"
import { env } from "./harness.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

// A value can arrive with any type that the JSON of the configuration has.
type Change = Partial<Record<keyof Env, unknown>>

const NONE: Change = {
  ...{ UPSTREAM: undefined, CALLBACK_URL: undefined, LIMITS: undefined },
  ...{ CALLBACK_SECRET: undefined, INTERNAL_SECRET: undefined },
  ...{ VERSION: undefined, DEBUG: undefined, ALLOWED_ORIGINS: undefined },
}

const read = (change: Change = {}) =>
  configOf({ ...env, ...change } as unknown as Env)
/** The door, for whoever knocks at this URL. */
const doorIn = (change: Change, asked = "https://other.test/rooms/a") =>
  read(change).doorAt(new URL(asked))
/** Only the URL and the keys. */
const bare = (change: Change = {}) => read({ ...NONE, ...change })

const [KEY] = JSON.parse(env.TICKET_PUBLIC_KEYS).keys as [object]
const keys = (...all: unknown[]) => JSON.stringify({ keys: all })

/** The names that went to the log as ignored. */
function hear() {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  return () => warn.mock.calls.map(([line]) => JSON.parse(String(line)))
}

describe("with only the URL and the keys", () => {
  test("it is embedded, and nothing is missing", () => {
    const said = hear()
    expect(bare()).toMatchObject({
      ...{ mode: "embedded", flaw: null, roomFlaw: null },
      ...{ callbackUrl: "", agentUrl: "", internalSecret: "" },
      ...{ hasTestRooms: true, hasKickIndex: true, debug: false },
      ...{ retentionMs: null, locationHint: null, jurisdiction: null },
      limits: DEFAULT_LIMITS,
    })
    expect(said()).toEqual([])
  })

  test("reads once per instance", () => {
    const bindings = { ...env }
    expect(configOf(bindings)).toBe(configOf(bindings))
    expect(configOf({ ...env })).not.toBe(configOf(bindings))
  })
})

describe("what closes the whole relay", () => {
  test.each<[string, unknown[]]>([
    ["PUBLIC_URL", ["relay.acme.com", "wss://relay.acme.com", 7, {}, "//"]],
    [
      "TICKET_PUBLIC_KEYS",
      [
        ...[undefined, "", "{", "null", "[]", "{}", '{"keys":{}}', 7, true],
        ...[keys(), keys(null), keys(7), keys(KEY, null)],
        ...[keys({ ...KEY, kid: undefined }), keys({ ...KEY, kid: "" })],
        ...[keys({ ...KEY, kty: "EC" }), keys({ ...KEY, crv: "X25519" })],
        ...[keys({ ...KEY, x: undefined }), keys({ ...KEY, x: "short" })],
        ...[keys({ ...KEY, kinds: 7 }), keys({ ...KEY, kinds: "test" })],
      ],
    ],
    ["UPSTREAM", ["remote", "API", "constructor", 1, []]],
    ["LOCATION_HINT", ["brazil", "SAM", 7, ["sam"]]],
    ["JURISDICTION", ["br", "EU", "eu ,us", true]],
  ])("%s missing or invalid is named, and does not throw", (name, wrong) => {
    for (const value of wrong)
      expect(read({ [name]: value }).flaw, JSON.stringify(value)).toBe(name)
  })

  test("an invalid key closes the door, and the good ones beside it still work", () => {
    const published = (TICKET_PUBLIC_KEYS: string) =>
      JSON.parse(read({ TICKET_PUBLIC_KEYS }).ticketKeys)
    expect(published(keys({ ...KEY, x: "short" }, KEY))).toEqual({
      keys: [KEY],
    })
    for (const none of ["{", keys(), keys(null)])
      expect(published(none)).toEqual({ keys: [] })
  })

  test("with a good value, none of them is a flaw", () => {
    const good = [
      ...["none", "embedded", "api"].map((UPSTREAM) => ({ UPSTREAM })),
      ...["sam", "apac-ne", "me", ""].map((v) => ({ LOCATION_HINT: v })),
      ...["eu", "us", "fedramp", ""].map((v) => ({ JURISDICTION: v })),
      { TICKET_PUBLIC_KEYS: keys({ ...KEY, kinds: [] }) },
      ...[undefined, "", " ", " https://relay.acme.com/ "].map((v) => ({
        PUBLIC_URL: v,
      })),
    ]
    for (const change of good)
      expect(read(change).flaw, JSON.stringify(change)).toBeNull()
  })

  test("with a mode that does not exist, does not guess another", () => {
    expect(read({ UPSTREAM: "ap" }).mode).toBeNull()
    expect(["none", "embedded", "api"].every(isMode)).toBe(true)
    expect([undefined, "", "API", 1].some(isMode)).toBe(false)
  })
})

describe("what only closes the rooms that are not test rooms", () => {
  const api = { ...NONE, UPSTREAM: "api" }
  const agents = { ...NONE, AGENT_URL: "https://agents.test/relay" }
  const signed = { CALLBACK_SECRET: "secret" }

  test.each<[string, Change, string | null]>([
    ["api without a URL", { ...api, ...signed }, "CALLBACK_URL"],
    [
      "api with an invalid URL",
      { ...api, ...signed, CALLBACK_URL: "api.test" },
      "CALLBACK_URL",
    ],
    [
      "a URL to which no path can be added",
      { ...api, ...signed, CALLBACK_URL: "https://api.test/?a=1" },
      "CALLBACK_URL",
    ],
    [
      "a URL with a password, which fetch refuses",
      { ...api, ...signed, CALLBACK_URL: "https://ana:x@api.test" },
      "CALLBACK_URL",
    ],
    [
      "api without the secret",
      { ...api, CALLBACK_URL: "https://api.test" },
      "CALLBACK_SECRET",
    ],
    [
      "a secret of commas only",
      { ...api, CALLBACK_URL: "https://api.test", CALLBACK_SECRET: " , " },
      "CALLBACK_SECRET",
    ],
    ["the agents without the secret", agents, "CALLBACK_SECRET"],
    ["the agents with everything", { ...agents, ...signed }, null],
    [
      "an invalid agents URL",
      { ...agents, ...signed, AGENT_URL: "ftp://agents.test" },
      "AGENT_URL",
    ],
    ["none, which calls nobody", { ...agents, UPSTREAM: "none" }, null],
  ])("%s", (_, change, roomFlaw) => {
    expect(read(change)).toMatchObject({ flaw: null, roomFlaw })
  })
})

describe("the URLs", () => {
  test("lose the slash at the end", () => {
    const change = {
      UPSTREAM: "api",
      CALLBACK_URL: "https://api.acme.com/internal/relay//",
      AGENT_URL: "https://api.acme.com/",
    }
    expect(read(change)).toMatchObject({
      callbackUrl: "https://api.acme.com/internal/relay",
      agentUrl: "https://api.acme.com",
    })
  })

  test("with PUBLIC_URL, it is the only audience, wherever the request comes from", () => {
    const change = { PUBLIC_URL: "https://Relay.Acme.com:443/" }
    for (const asked of [
      ...["https://relay.acme.com/healthz", "https://b.workers.dev/rooms/a"],
      "http://localhost:8787/",
    ])
      expect(doorIn(change, asked), asked).toMatchObject({
        ...{ audiences: ["https://relay.acme.com"], isSecure: true },
      })
  })

  test("without it, it is the origin of the request, and one request's does not stay for the next", () => {
    const { doorAt } = read({ PUBLIC_URL: undefined })
    for (const [asked, audience] of [
      ["https://relay.acme.com/rooms/a", "https://relay.acme.com"],
      ["https://Relay.Other.com:443/rooms/a", "https://relay.other.com"],
      ["https://relay.acme.com:8443/", "https://relay.acme.com:8443"],
    ] as const)
      expect(doorAt(new URL(asked)).audiences, asked).toEqual([audience])
  })

  test("without it, only a URL on this computer opens without encryption, and to pages here", () => {
    const none = { ...{ PUBLIC_URL: "", ALLOWED_ORIGINS: "" } }
    const local = doorIn(none, "http://localhost:8787/rooms/a")
    expect(local).toMatchObject({
      isSecure: false,
      audiences: expect.arrayContaining(["http://127.0.0.1:8787"]),
    })
    expect(local.isAllowed("http://localhost:5173")).toBe(true)
    for (const asked of [
      ...["http://relay.acme.com/", "http://localhost.mal.test/"],
      "http://192.168.0.7:8787/",
    ]) {
      const door = doorIn(none, asked)
      expect(door.isSecure, asked).toBe(true)
      expect(door.isAllowed("http://localhost:5173"), asked).toBe(false)
    }
  })

  test("of origins are valid with extra spaces and slashes, and only they are", () => {
    const { isAllowed } = doorIn({
      ALLOWED_ORIGINS: " https://app.acme.com/ ,, app://localhost",
    })
    for (const origin of ["https://app.acme.com", "app://localhost"])
      expect(isAllowed(origin), origin).toBe(true)
    for (const origin of [
      ...["", "null", "https://acme.com", "https://app.acme.com.mal.test"],
      ...["http://localhost:5173", "https://app.acme.com:8443"],
    ])
      expect(isAllowed(origin), origin).toBe(false)
  })

  test.each(["127.0.0.1", "localhost", "[::1]"])(
    "with the relay at %s, the three names work on the same port, and so does any origin here",
    (host) => {
      const { audiences, isAllowed, isSecure } = doorIn({
        ...{ PUBLIC_URL: `http://${host}:8790`, ALLOWED_ORIGINS: "" },
      })
      expect(audiences).toEqual([
        "http://127.0.0.1:8790",
        "http://localhost:8790",
        "http://[::1]:8790",
      ])
      expect(isSecure).toBe(false)
      for (const origin of [
        ...["http://localhost:5173", "http://127.0.0.1:3000"],
        ...["https://[::1]", "http://localhost", "http://acme.localhost:3000"],
      ])
        expect(isAllowed(origin), origin).toBe(true)
      for (const origin of [
        ...["https://app.test", "http://localhost.mal.test", "null", ""],
        ...["http://192.168.0.7:5173", "http://mallocalhost:5173"],
      ])
        expect(isAllowed(origin), origin).toBe(false)
    },
  )
})

describe("the settings", () => {
  test("the index per person is off only in api mode, and the variable decides", () => {
    const on = (UPSTREAM: string, KICK_INDEX?: unknown) =>
      read({ UPSTREAM, KICK_INDEX }).hasKickIndex
    expect([on("none"), on("embedded"), on("api")]).toEqual([true, true, false])
    expect([on("api", "1"), on("none", "0")]).toEqual([true, false])
    expect([on("api", 1), on("none", 0)]).toEqual([true, false])
  })

  test("one that is neither 0 nor 1 keeps the default, and goes to the log once", () => {
    const said = hear()
    const change: Change = {
      ...{ TEST_ROOMS: "false", KICK_INDEX: "yes", DEBUG: true },
      ...{ ARCHIVE_DAYS: "a month", LIMITS: { docSync: 1 } },
    }
    const bindings = { ...env, ...change } as unknown as Env
    expect(configOf(bindings)).toMatchObject({
      ...{ hasTestRooms: true, hasKickIndex: false, debug: false },
      ...{ retentionMs: null, flaw: null, roomFlaw: null },
    })
    configOf(bindings)
    expect(said()).toEqual([
      {
        ev: "settings-ignored",
        version: env.VERSION,
        names: expect.arrayContaining([
          ...["TEST_ROOMS", "KICK_INDEX", "DEBUG", "ARCHIVE_DAYS", "docSync"],
        ]),
      },
    ])
    expect(said()[0].names).toHaveLength(5)
  })

  test("the retention comes in days", () => {
    const kept = (ARCHIVE_DAYS: unknown) => read({ ARCHIVE_DAYS }).retentionMs
    expect([kept("30"), kept(0.5)]).toEqual([2_592_000_000, 43_200_000])
    hear()
    for (const wrong of ["0", "-1", "Infinity", "NaN", "abc"])
      expect(kept(wrong), wrong).toBeNull()
  })

  test("the version is the one given, the deploy tag or the package number", () => {
    const CF_VERSION = { id: "1", tag: "abc123", timestamp: "" }
    const named = (change: Change) => bare(change).version
    expect(named({ VERSION: "v7", CF_VERSION })).toBe("v7")
    expect(named({ VERSION: " ", CF_VERSION })).toBe("abc123")
    const { release } = bare()
    expect(release).toMatch(/^\d+\.\d+\.\d+/)
    for (const tag of ["", undefined])
      expect(named({ CF_VERSION: { ...CF_VERSION, tag } })).toBe(release)
    expect(named({ CF_VERSION: undefined })).toBe(release)
  })
})

describe("the limits", () => {
  test("bring only what changes, as an object or as text", () => {
    const asked = { docSyncMs: 5_000, maxConnections: 3 }
    const wanted = { limits: { ...DEFAULT_LIMITS, ...asked }, ignored: [] }
    expect(limitsOf(asked)).toEqual(wanted)
    expect(limitsOf(JSON.stringify(asked))).toEqual(wanted)
    for (const none of [undefined, "", {}, "{}"])
      expect(limitsOf(none)).toEqual({ limits: DEFAULT_LIMITS, ignored: [] })
  })

  test("one that would turn everything away, or nothing, falls back to the default and is named", () => {
    const wrong = [0, -1, Number.NaN, Infinity, "5000", null, true, [5], {}]
    for (const value of wrong)
      expect(limitsOf({ docSyncMs: value, readMs: 7 }), `${value}`).toEqual({
        limits: { ...DEFAULT_LIMITS, readMs: 7 },
        ignored: ["docSyncMs"],
      })
  })

  test("a name that does not exist is named, even one that JavaScript knows", () => {
    const asked = '{"DOC_SYNC_MS":5,"toString":5,"__proto__":5,"frameMs":5}'
    expect(limitsOf(asked)).toEqual({
      limits: { ...DEFAULT_LIMITS, frameMs: 5 },
      ignored: ["DOC_SYNC_MS", "toString", "__proto__"],
    })
  })

  test("what cannot be read is named whole, and the defaults do not change", () => {
    for (const wrong of ["{", "7", "[]", " ", null, 7, []])
      expect(limitsOf(wrong), JSON.stringify(wrong)).toEqual({
        limits: DEFAULT_LIMITS,
        ignored: ["LIMITS"],
      })
    limitsOf({ frameMs: 1 }).limits.frameMs = 2
    expect(DEFAULT_LIMITS.frameMs).toBe(50)
  })
})
