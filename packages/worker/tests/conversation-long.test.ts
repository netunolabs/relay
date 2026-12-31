import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import type { SyncBatch } from "@netunolabs/relay-contract"
import { afterEach, expect, test, vi } from "vitest"
import { Agents, ConversationTab } from "./conversation-peer.ts"
import {
  type FakeApi,
  info,
  inside,
  kick,
  mockApi,
  stubOf,
  until,
  wiki,
} from "./harness.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const MANY = 20_000
const ANA = "user:ana"

/** An API that has everything the room has delivered, however much that is. */
function patientApi(): FakeApi {
  const api = mockApi()
  api.on.set("sync", (body) => {
    const { to } = JSON.parse(body) as SyncBatch
    return Response.json({ outcome: "stored", last: to })
  })
  return api
}

const delivered = (name: string) =>
  until(async () => (await info(name)).pending === 0, "delivered")

/** A conversation from today with many messages, all delivered. */
async function build(name: string) {
  const ana = await ConversationTab.open(name, ANA)
  ana.post("the first", "m1")
  await ana.posted("m1")
  await delivered(name)
  ana.ws.close(1000)
  const count = `WITH RECURSIVE s (n) AS (SELECT 2 UNION ALL SELECT n + 1 FROM s WHERE n < ${MANY})`
  const data = `'{"id":"m' || n || '","parts":[{"type":"text","text":"hi"}],"status":"done"}'`
  await inside(name, (sql) => {
    const { n } = sql.exec<{ n: number }>("SELECT n FROM blocks").one()
    sql.exec(
      `${count} INSERT INTO log (id, kind, actor, at, data) SELECT ? + n, 'message', ?, ?, CAST(${data} AS BLOB) FROM s`,
      n * 2 ** 32,
      ANA,
      Date.now(),
    )
    const messages = `${count} INSERT INTO messages SELECT ?, 'm' || n, n, ? FROM s`
    sql.exec(messages, n, ANA)
    const spent = JSON.stringify([Math.floor(Date.now() / 86_400_000), 0, MANY])
    const note = "UPDATE meta SET v = ? WHERE k = ?"
    sql.exec(note, MANY, `${n}.acked`)
    sql.exec(note, spent, `${n}.spent`)
  })
}

/** How many rows each query of the room has read, from now on. */
async function watch(name: string) {
  const proto = await inside(
    name,
    (sql) => Object.getPrototypeOf(sql) as SqlStorage,
  )
  const exec = vi.spyOn(proto, "exec")
  const reads = () =>
    inside(name, () =>
      exec.mock.results.map((r) => (r.value as { rowsRead: number }).rowsRead),
    )
  return { exec, reads }
}

// Reading and parsing up to 4 MB that the API already has would hold the room at every question.
test("a question only reads what the API has not confirmed yet", async () => {
  const agents = new Agents(patientApi())
  const name = wiki()
  const ana = await ConversationTab.open(name, ANA)
  for (let i = 0; i < 40; i++) ana.post("hi", `m${i}`)
  await ana.posted("m39")
  await delivered(name)
  const { reads } = await watch(name)
  ana.ask("?", "q")
  const { messages } = (await agents.turn()).request
  expect(messages.map((m) => m.id)).toEqual(["q"])
  expect(Math.max(...(await reads()))).toBeLessThan(10)
})

// A conversation that is never empty keeps the whole log: nothing may walk through it.
test("with 20 thousand messages on disk, the room only reads the last ones", async () => {
  const agents = new Agents(patientApi())
  const name = wiki()
  await build(name)
  const { exec, reads } = await watch(name)
  await evictDurableObject(stubOf(name))
  exec.mockClear()

  const ana = await ConversationTab.open(name, ANA)
  expect([ana.list.length, ana.list.at(-1)?.seq]).toEqual([50, MANY])
  ana.ask("?", "m2")
  expect(await ana.posted("m2")).toBe(2)
  ana.ask("?", "new")
  expect(await ana.posted("new")).toBe(MANY + 1)
  const speech = await agents.turn()
  speech.say("hi")
  speech.finish()
  await ana.answered()
  await delivered(name)
  await runDurableObjectAlarm(stubOf(name))
  await kick(name, ANA)
  await ana.out()

  const most = Math.max(...(await reads()))
  expect(most).toBeGreaterThanOrEqual(50)
  expect(most).toBeLessThan(100)
})
