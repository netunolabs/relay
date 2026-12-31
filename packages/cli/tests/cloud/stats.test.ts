import { describe, expect, test } from "vitest"
import { stats } from "../../src/commands/stats.ts"
import {
  cloudflare,
  hurried,
  standIn,
  terminal,
  watchTerminal,
} from "./cloudflare.ts"

watchTerminal()

const METRICS = "analytics_engine/sql"
const data = (...rows: object[]) => Response.json({ data: rows })
const broken = () => new Response("Unknown table acme_relay", { status: 422 })

const SYNC = { ev: "sync", block: "doc", outcome: "stored", total: "7" }
const LOG = { level: "warn", ev: "outbox-retry", total: 2 }

describe("relay stats", () => {
  test("adds up the metrics and the logs of the last hour", async () => {
    standIn({ metrics: "acme_relay" })
    const asked = cloudflare(({ path }) =>
      path === METRICS ? data({ ...SYNC, variance: "0" }) : data(LOG),
    )
    expect(await stats.run([])).toBe(0)
    for (const part of ["sync", "stored", "outbox-retry", "p95_ms"])
      expect(terminal.out).toContain(part)
    expect(terminal.out).not.toContain("variance")
    // A string would come out inside quotes.
    expect(terminal.out).toMatch(/│ 7 +│/)
    expect(asked).toHaveLength(2)
    for (const { body } of asked) expect(body).toContain("INTERVAL '60' MINUTE")
    expect(asked[1]?.body).toContain("scriptName = 'acme-relay'")
  })

  test("without the dataset, only reads the logs, for the minutes asked for", async () => {
    standIn()
    const asked = cloudflare(() => data())
    expect(await stats.run(["5"])).toBe(0)
    expect(asked.map(({ path }) => path)).toEqual(["analytics/sql"])
    expect(asked[0]?.body).toContain("INTERVAL '5' MINUTE")
    expect(terminal.out).toContain("only the logs")
    expect(terminal.out).toContain("logs: nothing in the last 5 min")
  })

  test("exits with 1 when something cannot be read, and still prints the rest", async () => {
    standIn({ metrics: "acme_relay" })
    cloudflare(({ path }) => (path === METRICS ? broken() : data(LOG)))
    expect(await stats.run([])).toBe(1)
    expect(terminal.err).toContain("metrics: Cloudflare did not answer")
    expect(terminal.out).toContain("outbox-retry")
  })

  test.for([["0"], ["1.5"], ["arrived"], ["-3"]])(
    "refuses %j as minutes",
    async (args) => {
      standIn()
      await expect(stats.run(args)).rejects.toMatchObject({ exit: 2 })
    },
  )
})

describe("relay stats --wait", () => {
  const wait = (version: string) =>
    hurried(() => stats.run(["--wait", version]))

  test("only ends with the metrics and the logs of that version, and does not ask twice for what came", async () => {
    standIn({ metrics: "acme_relay" })
    let logs = 0
    const asked = cloudflare(({ path }) => {
      if (path === METRICS) return data(SYNC)
      return ++logs < 3 ? data() : data(LOG)
    })
    expect(await wait("abc123")).toBe(0)
    expect(asked.map(({ path }) => path)).toEqual([
      ...[METRICS, "analytics/sql", "analytics/sql", "analytics/sql"],
    ])
    expect(asked[0]?.body).toContain("blob3 = 'abc123'")
    expect(asked[1]?.body).toContain("attributes['version'] = 'abc123'")
    expect(terminal.out).toContain("ok  metrics of version abc123")
    expect(terminal.out).toContain("ok  logs of version abc123")
  })

  test("treats a table that does not exist yet as an empty one", async () => {
    standIn({ metrics: "acme_relay" })
    let tries = 0
    cloudflare(({ path }) => {
      if (path !== METRICS) return data(LOG)
      return ++tries < 2 ? broken() : data(SYNC)
    })
    expect(await wait("abc123")).toBe(0)
  })

  test("gives up after 5 min, and says what was missing and why", async () => {
    standIn({ metrics: "acme_relay" })
    cloudflare(({ path }) => (path === METRICS ? broken() : data()))
    const e = String(await wait("abc123"))
    expect(e).toContain("version abc123 did not show up in 5 min")
    expect(e).toMatch(/metrics \(.*Unknown table.*\) and logs$/)
  })

  test("stops at the first refused token: waiting does not fix it", async () => {
    standIn()
    const asked = cloudflare(() => new Response("{}", { status: 403 }))
    expect(String(await wait("abc123"))).toMatch(
      /refused CLOUDFLARE_API_TOKEN \(403\).*Observability Read/,
    )
    expect(asked).toHaveLength(1)
  })

  test("without metrics, the logs are enough", async () => {
    standIn()
    cloudflare(() => data(LOG))
    expect(await wait("abc123")).toBe(0)
  })
})
