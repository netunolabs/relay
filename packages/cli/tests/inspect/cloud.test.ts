import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { inspect } from "node:util"
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest"
import type { RelayConfig } from "../../src/config.ts"
import { openCloud } from "../../src/inspect/cloud/index.ts"
import { serveSource } from "../../src/inspect/http/serve.ts"
import type { Source } from "../../src/inspect/protocol.ts"
import { temporary } from "../temporary.ts"
import { ask } from "../web.ts"

const ACCOUNT = "0123456789abcdef".repeat(2)
const TOKEN = "an-invented-token"
const ENV = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN }
const API: RelayConfig = {
  ...{ name: "acme-relay", url: "https://relay.acme.test", upstream: "api" },
  callbackUrl: "https://api.acme.test/internal/relay",
  metrics: "acme_relay",
}
const EMBEDDED: RelayConfig = {
  ...{ name: "acme-relay", url: "https://relay.acme.test" },
  ...{ agentUrl: "https://agent.acme.test/relay", metrics: "acme_relay" },
}
/** Now, in whole seconds, as Analytics Engine counts. */
const NOW = Math.floor(Date.now() / 1_000)

type Reply = unknown[] | Response

interface Script {
  /** Depends on the table and on what the query asks for. */
  metrics?: (sql: string) => Reply
  logs?: (sql: string) => Reply
  /** Depends on the path and the search. */
  list?: (path: string) => Response
  /** The relay itself, for what a room is asked. */
  room?: (path: string, headers: Headers) => Response
}

const data = (rows: unknown[]) =>
  Response.json({ data: rows, rows: rows.length })
const answer = (reply: Reply) => (Array.isArray(reply) ? data(reply) : reply)

/** The fake Cloudflare, with the answers of the test. Returns what it heard. */
function cloudflare({ metrics, logs, list, room }: Script = {}) {
  const asked: string[] = []
  vi.stubGlobal("fetch", async (to: string | URL, init: RequestInit = {}) => {
    const url = new URL(to)
    if (url.pathname === "/healthz")
      return Response.json({ ok: true, release: "9.8.7" })
    if (room && url.origin === API.url)
      return room(url.pathname, new Headers(init.headers))
    expect(url.origin).toBe("https://api.cloudflare.com")
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${TOKEN}`,
    )
    const root = `/client/v4/accounts/${ACCOUNT}/`
    expect(url.pathname.startsWith(root)).toBe(true)
    const path = url.pathname.slice(root.length) + url.search
    const body = `${init.body ?? ""}`.replace(/\s+/g, " ")
    if (path === "analytics_engine/sql") {
      if (!body.includes("FROM")) return data([{ message: "relay" }])
      asked.push(body)
      return answer(metrics?.(body) ?? [])
    }
    if (path === "analytics/sql") {
      const { query } = JSON.parse(`${init.body}`)
      // The one that only checks the token, on open.
      const isTrial = `${query}`.includes("INTERVAL '1' MINUTE")
      if (!isTrial) asked.push(`${query}`.replace(/\s+/g, " "))
      return answer(logs?.(query) ?? [])
    }
    expect(init.method ?? "GET").toBe("GET")
    return list?.(path) ?? Response.json({ result: [] })
  })
  return asked
}
afterEach(() => vi.unstubAllGlobals())

const said: string[] = []
async function open(
  config: unknown = API,
  { env = ENV, content = false }: { env?: object; content?: boolean } = {},
): Promise<Source> {
  const root = temporary()
  if (config)
    writeFileSync(join(root, "netuno-relay.json"), JSON.stringify(config))
  said.length = 0
  const say = (line: string) => void said.push(line)
  return openCloud({ ...{ root, env: { ...env }, content }, say })
}

/** What a source answers through a method that it may not have. */
const need = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error("the source does not answer this")
  return v
}

describe("what it takes to open the live relay", () => {
  test.for<[config: unknown, env: object, why: string]>([
    [null, ENV, "there is no netuno-relay.json in"],
    [{ ...API, name: "A" }, ENV, "the relay config has problems"],
    [API, { ...ENV, CLOUDFLARE_API_TOKEN: "" }, "missing CLOUDFLARE_API_TOKEN"],
    [
      API,
      { ...ENV, CLOUDFLARE_API_TOKEN: " \n" },
      "missing CLOUDFLARE_API_TOKEN",
    ],
    [API, { CLOUDFLARE_API_TOKEN: TOKEN }, "missing CLOUDFLARE_ACCOUNT_ID"],
    [
      API,
      { ...ENV, CLOUDFLARE_ACCOUNT_ID: "../x" },
      "is not the id of an account",
    ],
  ])("%j", async ([config, env, why]) => {
    cloudflare()
    await expect(open(config, { env })).rejects.toThrow(why)
  })

  test("a refused token stops in the terminal, and names the permission", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 403 }))
    await expect(open()).rejects.toThrow(
      /refused CLOUDFLARE_API_TOKEN \(403\).+Account Analytics Read/,
    )
  })

  test("refused logs name both permissions, and only stop a relay without metrics", async () => {
    const denied = () => new Response("no", { status: 403 })
    const why = /Account Analytics Read and Workers Observability Read/
    cloudflare({ logs: denied })
    await expect(open({ ...API, metrics: false })).rejects.toThrow(why)
    const source = await open()
    expect(said[0]).toMatch(/^no logs: Cloudflare refused/)
    expect(said[0]).toMatch(why)
    expect(await need(source.rooms)()).toEqual({ rooms: [], hasMore: false })
  })

  test("without a network, it says why", async () => {
    vi.stubGlobal("fetch", async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ENOTFOUND" },
      })
    })
    await expect(open()).rejects.toThrow("Cloudflare: ENOTFOUND")
  })

  test.for([
    ...["my-token\non-two-lines", "my-token\r\non-two-lines"],
    ...["my-token in-two", "my-token\0", "“my-token”"],
  ])("%j is not a token, and the refusal does not repeat it", async (token) => {
    // Without the fake network: it is the real `fetch` that quotes the token, in the header.
    const env = { ...ENV, CLOUDFLARE_API_TOKEN: token }
    const refused = await open(API, { env }).catch((e: Error) => e)
    expect(`${refused}`).toContain("CLOUDFLARE_API_TOKEN has a space")
    expect(inspect(refused, { depth: null })).not.toContain("my-token")
  })

  test("a line break at the end of the token does no harm", async () => {
    cloudflare()
    await open(API, { env: { ...ENV, CLOUDFLARE_API_TOKEN: `${TOKEN}\n` } })
  })

  test("the token is not shown, not even in an error that repeats it", async () => {
    cloudflare({
      metrics: () => new Response(`see: Bearer ${TOKEN}`, { status: 422 }),
    })
    const source = await open()
    const refused = await need(source.rooms)().catch((e: Error) => e)
    expect(`${refused}`).toContain("(422): see: Bearer …")
    const shown = inspect([source, refused, said], { depth: null })
    expect(shown).not.toContain(TOKEN)
  })
})

describe("what the live relay says of itself", () => {
  test("it is the cloud, at the live version, with what it can answer", async () => {
    cloudflare()
    const source = await open()
    expect(await source.status()).toMatchObject({
      ...{ place: "cloud", version: "9.8.7", folder: null, mode: "api" },
      ...{ url: API.url, api: API.callbackUrl, agent: API.callbackUrl },
      panels: ["rooms", "calls", "metrics", "logs"],
    })
  })

  test("without metrics, only the logs are left", async () => {
    cloudflare()
    const source = await open({ ...API, metrics: false })
    expect((await source.status()).panels).toEqual(["logs"])
    expect([source.rooms, source.calls, source.metrics]).toEqual([
      ...[undefined, undefined, undefined],
    ])
    expect(said).toEqual([expect.stringContaining("Without `metrics`")])
  })

  test("it is read-only: there are no faults, no content and no SQL", async () => {
    cloudflare()
    const served = await serveSource(await open(), 0)
    onTestFinished(() => served.close())
    const at = (path: string) => `${served.url}/api/${path}`
    const post = { method: "POST", headers: { "x-realtime-inspect": "1" } }
    const answers = [
      await ask(at("chaos"), { ...post, body: '{"do":"clear"}' }),
      await ask(at("sql"), {
        ...post,
        body: '{"room":"a","of":"room","query":"SELECT 1"}',
      }),
      ...[
        "info",
        "people",
        "doc",
        "conversations/chat",
        "conversations/chat/history",
      ].map((path) => ask(at(`rooms/room/${path}`))),
    ]
    for (const { status, body } of await Promise.all(answers))
      expect([status, JSON.parse(body).code]).toEqual([404, "not_here"])
  })
})

describe("the rooms", () => {
  test("come from the last measure of each one, and a quiet one has nobody left", async () => {
    const asked = cloudflare({
      metrics: () => [
        { room: "letter:1", connections: 3, at: `${NOW - 40}` },
        { room: "letter:2", connections: 2, at: `${NOW - 3_600}` },
        { room: "not a room", connections: 1, at: `${NOW}` },
      ],
    })
    const { rooms, hasMore } = await need((await open()).rooms)()
    expect(hasMore).toBe(false)
    expect(rooms).toMatchObject([
      { room: "letter:1", heat: "hot", connections: 3, at: (NOW - 40) * 1_000 },
      { room: "letter:2", heat: "asleep", connections: 0 },
    ])
    expect(asked).toEqual([
      expect.stringMatching(/FROM acme_relay WHERE .+ index1 = 'gauge'/),
    ])
  })

  test("over a thousand, only the most recent come, with a sign that there are more", async () => {
    cloudflare({
      metrics(sql) {
        const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1])
        return Array.from({ length: Math.min(limit, 1_500) }, (_, i) => ({
          ...{ room: `letter:${i}`, connections: 1, at: `${NOW - i}` },
        }))
      },
    })
    const { rooms, hasMore } = await need((await open()).rooms)()
    expect([rooms.length, hasMore]).toEqual([1_000, true])
    expect(rooms.at(-1)?.room).toBe("letter:999")
  })
})

describe("the calls", () => {
  const sync = (at: number, room: string, outcome = "stored", ms = 12) => ({
    ...{ ev: "sync", room, outcome, ms, at: `${at}` },
  })

  test("are one row per measure, with where it went and how it ended", async () => {
    cloudflare({
      metrics: () => [
        { ...sync(NOW, "a"), ev: "turn", outcome: "timeout" },
        sync(NOW - 1, "a", "unreachable"),
        sync(NOW - 2, "a", "503"),
        sync(NOW - 3, "a", "gap"),
        { ...sync(NOW - 4, "a", ""), ev: "load" },
        { ...sync(NOW - 5, "a", "500"), ev: "load" },
        sync(NOW - 6, "a", "200"),
        { ...sync(NOW - 7, "a", "stopped"), ev: "turn" },
      ],
    })
    const { rows, hasMore } = await need((await open()).calls)({})
    const base = "api.acme.test/internal/relay"
    expect(hasMore).toBe(false)
    expect(
      rows.map(({ route, address, method, status, failure }) => [
        ...[route, method, address, status, failure],
      ]),
    ).toEqual([
      ["turn", "POST", `${base}/turn`, 200, null],
      ["sync", "POST", `${base}/sync`, 200, "the answer was not valid"],
      ["state", "GET", `${base}/rooms/a/state`, 500, null],
      ["state", "GET", `${base}/rooms/a/state`, 200, null],
      ["sync", "POST", `${base}/sync`, 200, "gap"],
      ["sync", "POST", `${base}/sync`, 503, null],
      ["sync", "POST", `${base}/sync`, null, "unreachable"],
      ["turn", "POST", `${base}/turn`, null, "timeout"],
    ])
    expect(rows[4]).toMatchObject({ ms: 12, leg: "api", at: (NOW - 3) * 1_000 })
    expect(rows.map(({ provoked }) => provoked).filter(Boolean)).toEqual([
      "the answer was stopped",
    ])
  })

  test("have the same number in every read, and no page repeats a row", async () => {
    const all = [
      ...[sync(NOW, "a"), sync(NOW, "b"), sync(NOW - 1, "c")],
      ...[sync(NOW - 1, "d"), sync(NOW - 2, "e")],
    ]
    let limit = 0
    const asked = cloudflare({
      metrics(sql) {
        limit = Number(/LIMIT (\d+)/.exec(sql)?.[1])
        const below = Number(/< toDateTime\((\d+)\)/.exec(sql)?.[1] ?? Infinity)
        const found = all.filter(({ at }) => Number(at) < below)
        // Cloudflare does not promise an order within the same second.
        return found.slice(0, limit).reverse()
      },
    })
    const calls = need((await open()).calls)
    const whole = await calls({})
    expect(whole.rows.map(({ room }) => room)).toEqual([..."ecdab"])
    expect(new Set(whole.rows.map(({ n }) => n)).size).toBe(5)

    const last = await calls({ max: 3 })
    expect(last).toEqual({ rows: whole.rows.slice(3), hasMore: true })
    const before = last.rows[0]?.n ?? 0
    const older = await calls({ max: 10, before })
    expect(older).toEqual({ rows: whole.rows.slice(0, 3), hasMore: false })
    expect(asked.at(-1)).toContain("ORDER BY at DESC LIMIT 10")
  })

  test.for<[seconds: number[], max: number]>([
    [[1, 2, 1], 2],
    [[1, 1, 1, 1], 1],
    [[30, 101, 101, 101], 200],
    [[4, 7, 2], 3],
    [[1_200, 5], 1_000],
  ])(
    "with %j per second, pages of %i bring all of them, once each",
    async ([seconds, max]) => {
      const all = seconds
        .flatMap((many, i) =>
          Array.from({ length: many }, (_, n) =>
            sync(NOW - seconds.length + i, `room-${i}-${n}`),
          ),
        )
        .reverse()
      cloudflare({
        metrics(sql) {
          const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1])
          const below = Number(
            /< toDateTime\((\d+)\)/.exec(sql)?.[1] ?? Infinity,
          )
          return all.filter(({ at }) => Number(at) < below).slice(0, limit)
        },
      })
      const calls = need((await open()).calls)
      const seen: (string | null)[] = []
      let before: number | undefined
      for (let hasMore = true; hasMore; ) {
        const page = await calls({ max, ...(before ? { before } : {}) })
        expect(page.rows.length).toBeGreaterThan(0)
        expect(page.rows.length).toBeLessThanOrEqual(max)
        seen.unshift(...page.rows.map(({ room }) => room))
        ;[before, hasMore] = [page.rows[0]?.n, page.hasMore]
      }
      expect(seen).toHaveLength(all.length)
      expect(new Set(seen).size).toBe(all.length)
    },
  )

  test("can be filtered by room and route, and a name that would escape the query is refused", async () => {
    const asked = cloudflare()
    const calls = need((await open()).calls)
    await calls({ room: "letter:1", route: "state" })
    expect(asked).toEqual([
      expect.stringMatching(/index1 IN \('load'\) AND blob1 = 'letter:1'/),
    ])
    expect(await calls({ route: "other" })).toEqual({
      rows: [],
      hasMore: false,
    })
    await expect(calls({ room: "x' OR '1'='1" })).rejects.toThrow(
      "is not a room name",
    )
    expect(asked).toHaveLength(1)
  })

  test("in embedded mode, are only the ones to the agent", async () => {
    const asked = cloudflare({
      metrics: () => [{ ...sync(NOW, "a", "done"), ev: "turn" }],
    })
    const calls = need((await open(EMBEDDED)).calls)
    expect((await calls({})).rows).toMatchObject([
      { leg: "agent", address: "agent.acme.test/relay/turn", status: 200 },
    ])
    expect(asked[0]).toContain("index1 IN ('turn')")
    expect((await calls({ route: "sync" })).rows).toEqual([])
  })
})

describe("the measures added up", () => {
  const rows = [
    {
      ...{ ev: "sync", outcome: "stored", times: "90", count: "300" },
      ...{ total_ms: 900, most_ms: 40, age: 2_000, at: `${NOW - 60}` },
    },
    {
      ...{ ev: "sync", outcome: "503", times: "10", count: "30" },
      ...{ total_ms: 100, most_ms: 9, age: 8_000, at: `${NOW - 5}` },
    },
  ]
  const spaces = [
    { id: "ns-room", class: "Room", script: "acme-relay" },
    { id: "ns-other", class: "Room", script: "other-worker" },
  ]
  /** Two pages of objects of our Worker. */
  const list = (path: string) => {
    if (!path.includes("/objects")) return Response.json({ result: spaces })
    expect(path).toContain("namespaces/ns-room/objects")
    const isFirst = !path.includes("cursor=")
    return Response.json({
      result: isFirst
        ? [{ id: "1", hasStoredData: true }]
        : [{ id: "2", hasStoredData: false }],
      result_info: { cursor: isFirst ? "next" : "" },
    })
  }

  test("join each outcome, and count the objects of this Worker", async () => {
    cloudflare({ metrics: () => rows, list })
    const metrics = need((await open()).metrics)
    const [sync, objects] = (await metrics()).metrics
    expect(sync).toEqual({
      ...{ of: "sync", times: 100, count: 330, age: 8_000 },
      ...{ ms: { mean: 10, most: 40 }, at: (NOW - 5) * 1_000 },
      outcomes: { stored: 90, "503": 10 },
    })
    expect(objects).toMatchObject({
      ...{ of: "objects", times: 2, count: 1, outcomes: { Room: 2 } },
    })
  })

  test("say that there are more when a class is too big to count to the end", async () => {
    let pages = 0
    cloudflare({
      metrics: () => rows,
      list(path) {
        if (!path.includes("/objects")) return Response.json({ result: spaces })
        pages++
        return Response.json({
          ...{ result: [{ id: `${pages}`, hasStoredData: true }] },
          result_info: { cursor: "next" },
        })
      },
    })
    const [, objects] = (await need((await open()).metrics)()).metrics
    expect(objects?.outcomes).toEqual({ "Room, at least": pages })
  })

  test("without the permission for the objects, go on without them, and warn once", async () => {
    cloudflare({
      metrics: () => rows,
      list: () => new Response("no", { status: 403 }),
    })
    const metrics = need((await open()).metrics)
    for (let i = 0; i < 2; i++)
      expect((await metrics()).metrics.map(({ of }) => of)).toEqual(["sync"])
    expect(
      said.filter((line) => line.includes("Workers Scripts Read")),
    ).toEqual([expect.stringContaining("without the count of the objects")])
  })
})

describe("the logs", () => {
  test("give an event back with its fields, and a bare error with its text", async () => {
    const event = { ev: "outbox-retry", room: "letter:1", version: "abc" }
    cloudflare({
      logs: () => [
        {
          ...{ timestamp: "2026-01-02 03:04:05.678", level: "warn", error: "" },
          attributes: { ...event, attempts: 2, "$metadata.id": "x" },
        },
        {
          ...{ timestamp: "2026-01-02T03:04:04Z", level: "error" },
          ...{ error: "Error: it crashed", attributes: "{}" },
        },
      ],
    })
    const { rows } = await need((await open()).logs)({})
    expect(rows).toMatchObject([
      {
        ...{ at: Date.UTC(2026, 0, 2, 3, 4, 4), level: "error", ev: null },
        ...{ room: null, message: "Error: it crashed", fields: null },
      },
      {
        ...{ at: Date.UTC(2026, 0, 2, 3, 4, 5, 678), level: "warn" },
        ...{ ev: "outbox-retry", room: "letter:1", fields: { attempts: 2 } },
        message: JSON.stringify({ ...event, attempts: 2 }),
      },
    ])
  })

  test("are asked for this Worker only, with the room, the level and the page", async () => {
    const asked = cloudflare()
    const logs = need((await open()).logs)
    const before = Date.UTC(2026, 0, 2) * 100
    await logs({ room: "letter:1", level: "error", before, max: 9_999 })
    for (const part of [
      `accountTag = '${ACCOUNT}' AND scriptName = 'acme-relay'`,
      "attributes['room'] = 'letter:1' AND level = 'error'",
      "timestamp < '2026-01-02T00:00:00.000Z'",
      "ORDER BY timestamp DESC LIMIT 1000",
    ])
      expect(asked[0]).toContain(part)
    await expect(logs({ level: "error' OR 1" })).rejects.toThrow("level")
  })
})

describe("with --content", () => {
  const env = { ...ENV, RELAY_INTERNAL_SECRET: "an-invented-secret" }

  test.for<[config: unknown, env: object, why: string]>([
    [API, ENV, "missing RELAY_INTERNAL_SECRET"],
    [{ ...API, metrics: false }, env, "missing `metrics`"],
  ])("%j", async ([config, env, why]) => {
    cloudflare()
    await expect(open(config, { env, content: true })).rejects.toThrow(why)
  })

  test("warns that it wakes the room, and does not create one that does not exist", async () => {
    cloudflare({ metrics: () => [{ total: "0" }] })
    const source = await open(API, { env, content: true })
    expect(said).toContainEqual(
      expect.stringContaining("wakes it on the live relay"),
    )
    expect((await source.status()).panels).toContain("content")
    // The fake `fetch` only knows Cloudflare: asking the room would fail in another way.
    await expect(need(source.info)("letter:9")).rejects.toThrow(
      "room letter:9 is not in the metrics",
    )
    expect(source.history).toBeUndefined()
  })

  test("asks the room with a call signed by the secret, and does not send the token", async () => {
    const seen: string[] = []
    cloudflare({
      metrics: () => [{ total: "7" }],
      room(path, headers) {
        seen.push(path)
        const sent = JSON.stringify([...headers])
        expect(sent).not.toContain(TOKEN)
        expect(sent).not.toContain(env.RELAY_INTERNAL_SECRET)
        return Response.json({ people: [] })
      },
    })
    const source = await open(API, { env, content: true })
    expect(await need(source.people)("letter:1")).toEqual({ people: [] })
    expect(seen).toEqual(["/internal/rooms/letter%3A1/people"])
  })
})
