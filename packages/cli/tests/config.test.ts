import { describe, expect, test } from "vitest"
import {
  ConfigError,
  configFrom,
  parseConfig,
  problemsIn,
} from "../src/config.ts"

const least = { name: "acme-relay", url: "https://relay.acme.com" }
const api = {
  ...least,
  upstream: "api",
  callbackUrl: "https://api.acme.com/internal/relay",
}
const pathsIn = (raw: unknown) => problemsIn(raw).map(({ path }) => path)

describe("a good config", () => {
  test("only needs the name: without a URL, it lives on workers.dev", () => {
    expect(configFrom(least)).toEqual(least)
    expect(configFrom({ name: "acme-relay" })).toEqual({ name: "acme-relay" })
  })

  test("can have every field of each mode", () => {
    const common = {
      origins: [
        ...["https://app.acme.com", "http://localhost:5173"],
        ...["app://localhost", "http://app.localhost"],
      ],
      ...{ testRooms: false, kickIndex: true },
      ...{ locationHint: "sam", jurisdiction: "eu" },
      ...{ limits: { docSyncMs: 5_000 }, metrics: "acme_relay" },
      admissions: { namespaceId: "1001", limit: 30, period: 10 },
    }
    const embedded = {
      ...{ ...least, ...common, upstream: "embedded", archiveDays: 30 },
      agentUrl: "https://agents.acme.com/relay",
    }
    expect(problemsIn({ ...api, ...common })).toEqual([])
    expect(problemsIn(embedded)).toEqual([])
    expect(problemsIn({ ...least, ...common, upstream: "none" })).toEqual([])
  })

  test("turns off the metrics and the admission limit with false", () => {
    const off = { ...least, metrics: false, admissions: false }
    expect(problemsIn(off)).toEqual([])
  })

  test("in `api`, says with null that the app does not have the handler yet", () => {
    expect(problemsIn({ ...api, callbackUrl: null })).toEqual([])
  })

  test("on workers.dev, has the name of the Worker in the URL", () => {
    const url = "https://acme-relay.acme.workers.dev"
    expect(problemsIn({ ...least, url })).toEqual([])
  })

  test("can ask the deploy to connect its domain", () => {
    expect(problemsIn({ ...least, customDomain: true })).toEqual([])
    expect(problemsIn({ ...least, customDomain: false })).toEqual([])
  })
})

describe("an invalid field is named", () => {
  test.for<[path: string, change: object]>([
    ["name", { name: undefined }],
    ["name", { name: "Acme Relay" }],
    ["name", { name: "acme_relay" }],
    ["name", { name: "acme-" }],
    ["name", { name: "a".repeat(64) }],
    ["url", { url: null }],
    ["url", { url: "relay.acme.com" }],
    ["url", { url: "http://relay.acme.com" }],
    ["url", { url: "https://relay.acme.com/rooms" }],
    ["url", { url: "https://me:password@relay.acme.com" }],
    ["url", { url: "https://other.acme.workers.dev" }],
    ["url", { url: "https://acme-relay.workers.dev" }],
    ["customDomain", { customDomain: "yes" }],
    ["upstream", { upstream: "API" }],
    ["callbackUrl", { upstream: "api", callbackUrl: "api.acme.com" }],
    ["callbackUrl", { upstream: "api", callbackUrl: "http://api.acme.com" }],
    ["callbackUrl", { upstream: "api", callbackUrl: "https://a.com/?b=1" }],
    ["agentUrl", { agentUrl: null }],
    ["origins", { origins: "https://app.acme.com" }],
    ["origins[1]", { origins: ["https://a.com", "https://a.com/"] }],
    ["origins[0]", { origins: ["https://App.acme.com"] }],
    ["origins[0]", { origins: ["https://app.acme.com:443"] }],
    ["origins[0]", { origins: ["https://app.acme.com/screen"] }],
    ["origins[0]", { origins: ["https://a.com,b.com"] }],
    ["origins[0]", { origins: ["*"] }],
    ["origins[0]", { origins: ["null"] }],
    ["testRooms", { testRooms: "0" }],
    ["kickIndex", { kickIndex: 1 }],
    ["archiveDays", { archiveDays: 0 }],
    ["archiveDays", { archiveDays: "30" }],
    ["locationHint", { locationHint: "brazil" }],
    ["jurisdiction", { jurisdiction: "br" }],
    ["limits", { limits: [] }],
    ["limits.docSyncMs", { limits: { docSyncMs: 0 } }],
    ["limits.docSyncMs", { limits: { docSyncMs: "5000" } }],
    ["metrics", { metrics: true }],
    ["metrics", { metrics: "acme-relay" }],
    ["metrics", { metrics: "relay; DROP" }],
    ["admissions", { admissions: true }],
    ["admissions.namespaceId", { admissions: { limit: 30, period: 10 } }],
    ["admissions.namespaceId", { admissions: { namespaceId: 1001 } }],
    ["admissions.limit", { admissions: { namespaceId: "1", limit: 1.5 } }],
    ["admissions.period", { admissions: { namespaceId: "1", period: 30 } }],
  ])("%s in %j", ([path, change]) => {
    expect(pathsIn({ ...least, ...change })).toEqual([path])
  })
})

describe("an unknown field is a problem", () => {
  test.for([
    ["callbackURL", { callbackURL: "https://api.acme.com" }],
    ["limits.DOC_SYNC_MS", { limits: { DOC_SYNC_MS: 5_000 } }],
    ["limits.toString", { limits: { toString: 1 } }],
    [
      "admissions.namespace_id",
      { admissions: { namespaceId: "1", namespace_id: "1" } },
    ],
  ] as const)("%s", ([path, change]) => {
    const [found, ...others] = problemsIn({ ...least, ...change })
    expect(others).toEqual([])
    expect(found?.path).toBe(path)
    expect(found?.message).toContain("unknown field")
  })

  test("and the message lists the known ones", () => {
    const [found] = problemsIn({ ...least, limits: { sync: 1 } })
    expect(found?.message).toContain("docSyncMs, conversationSyncMs")
  })
})

describe("what no field shows on its own", () => {
  test("`api` asks for the `callbackUrl`, or for a null that says there is none", () => {
    const [found] = problemsIn({ ...api, callbackUrl: undefined })
    expect(found?.path).toBe("callbackUrl")
    expect(found?.message).toMatch(/^missing: .* null/)
  })

  // Without this, what people write would stay on Cloudflare, and not in the app's database.
  test("a `callbackUrl` without `api` does not pass in silence", () => {
    const { upstream: _, ...forgotten } = api
    const [found] = problemsIn(forgotten)
    expect(found?.path).toBe("callbackUrl")
    expect(found?.message).toContain('this one is "embedded"')
  })

  test.for([undefined, "https://acme-relay.acme.workers.dev"])(
    "there is no domain to connect with the url %s",
    (url) => {
      expect(pathsIn({ ...least, url, customDomain: true })).toEqual([
        "customDomain",
      ])
      expect(problemsIn({ ...least, url, customDomain: false })).toEqual([])
    },
  )

  test("`agentUrl` and `archiveDays` only work in `embedded`", () => {
    const only = { agentUrl: "https://a.com", archiveDays: 7 }
    expect(pathsIn({ ...api, ...only })).toEqual(["agentUrl", "archiveDays"])
    expect(pathsIn({ ...least, ...only, upstream: "none" })).toEqual([
      "agentUrl",
      "archiveDays",
    ])
  })
})

describe("the check", () => {
  const wrong = {
    title: "acme",
    url: "relay.acme.com",
    limits: { frameMs: -1 },
  }

  test("returns every problem at once", () => {
    expect(pathsIn(wrong)).toEqual(["name", "title", "url", "limits.frameMs"])
  })

  test("throws an error that lists them, one per line", () => {
    const failed = () => configFrom(wrong)
    expect(failed).toThrow(ConfigError)
    expect(failed).toThrow(/name: missing: .*\n {2}title: .*\n {2}url: /)
  })

  test("reads the text of a file", () => {
    expect(parseConfig(JSON.stringify(least))).toEqual(least)
  })

  test.for(["", "{ name: 1 }", "[]", "null", '"acme"'])(
    "refuses a file that is not a JSON object: %j",
    (text) => {
      expect(() => parseConfig(text)).toThrow(ConfigError)
    },
  )
})
