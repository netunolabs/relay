import { evictDurableObject } from "cloudflare:test"
import { expect, test } from "vitest"
import { AGENT, Agents, ConversationTab, text } from "./conversation-peer.ts"
import {
  CHAT_BLOCK,
  info,
  inside,
  mockApi,
  stubOf,
  until,
  wiki,
} from "./harness.ts"
import { lay } from "./schema.ts"

const AT = Date.now() - 1_000
const N = 7
const FIRST_LINE = N * 2 ** 32 + 1

/** A question from Ana, and the answer left halfway when the room crashed. */
async function build(name: string, more: string[] = []) {
  const asked = { id: "q", parts: text("?"), status: "done", to: [AGENT] }
  await inside(name, (sql) => {
    lay(sql, name, { notes: { [`${N}.acked`]: 0 } })
    sql.exec("INSERT INTO blocks VALUES (?, ?)", N, CHAT_BLOCK)
    sql.exec(
      "INSERT INTO log (id, kind, actor, at, data) VALUES (?, 'message', 'user:ana', ?, ?)",
      FIRST_LINE,
      AT,
      new TextEncoder().encode(JSON.stringify(asked)).buffer as ArrayBuffer,
    )
    sql.exec("INSERT INTO messages VALUES (?, 'q', 1, 'user:ana')", N)
    sql.exec(
      "INSERT INTO turns VALUES (?, 'turn.1', ?, 'user:ana', 'q', ?, ?, NULL, NULL)",
      N,
      AGENT,
      AT,
      JSON.stringify(text("up to here")),
    )
    for (const statement of more) sql.exec(statement)
  })
  await evictDurableObject(stubOf(name))
}

test("a conversation from the first version opens with what it had", async () => {
  const api = mockApi()
  const name = wiki()
  await build(name)
  const ana = await ConversationTab.open(name, "user:ana")
  expect(ana.list).toMatchObject([
    { id: "q", seq: 1, at: AT, parts: text("?"), to: [AGENT] },
    {
      id: "turn.1",
      seq: 2,
      actor: AGENT,
      by: "user:ana",
      parts: text("up to here"),
      status: "interrupted",
      reason: "restart",
      replyTo: "q",
    },
  ])
  ana.post("?", "q")
  expect(await ana.posted("q")).toBe(1)
  await until(() => api.log(name).length === 2, "delivered")
  expect((await info(name)).stopped).toBeNull()
  expect(api.asked).toEqual([])
})

test("and with the queue, and continues the answer from the mark", async () => {
  const api = mockApi()
  const agents = new Agents(api)
  const name = wiki()
  const second = { id: "q2", parts: text("and?"), status: "done", to: [AGENT] }
  const call = (seq: number, id: string, turn: string) =>
    `INSERT INTO calls VALUES (${N}, '${AGENT}', ${seq}, '${id}', 'user:ana', NULL, ${AT}, ${AT}, ${turn}, 0)`
  await build(name, [
    `UPDATE turns SET cursor = '7', marked = '${JSON.stringify(text("up to"))}'`,
    call(1, "q", "'turn.1'"),
    `INSERT INTO messages VALUES (${N}, 'q2', 2, 'user:ana')`,
    `INSERT INTO log (id, kind, actor, at, data) VALUES (${FIRST_LINE + 1}, 'message', 'user:ana', ${AT}, CAST('${JSON.stringify(second)}' AS BLOB))`,
    call(2, "q2", "NULL"),
  ])
  const ana = await ConversationTab.open(name, "user:ana")
  expect(ana.waiting).toEqual([{ id: "q2", agent: AGENT, by: "user:ana" }])
  const again = await agents.turn()
  expect(again.request).toMatchObject({ turn: "turn.1", after: "7" })
  again.say(" the end")
  await ana.heard("up to the end")
  again.finish()
  expect(await ana.answered()).toMatchObject([
    { id: "turn.1", status: "done", parts: text("up to the end") },
  ])
  expect((await agents.turn(1)).request).toMatchObject({ replyTo: "q2" })
})
