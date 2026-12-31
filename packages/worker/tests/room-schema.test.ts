import { evictDurableObject } from "cloudflare:test"
import { Close } from "@netunolabs/relay-contract"
import { beforeEach, expect, test } from "vitest"
import { Tab } from "./conversation-peer.ts"
import { inside, mockApi, refusal, stubOf, ticket, wiki } from "./harness.ts"
import { lay, shapeOf, TABLES, VERSIONS, versionsOf } from "./schema.ts"

beforeEach(() => {
  mockApi()
})

const seen = (name: string) =>
  inside(name, (sql) => ({ shape: shapeOf(sql), versions: versionsOf(sql) }))
const TODAY = { shape: TABLES.toSorted(), versions: VERSIONS }

test("a new room has the same tables as one of the first version", async () => {
  const name = wiki()
  await Tab.open(name, "user:ana")
  expect(await seen(name)).toEqual(TODAY)
})

test("a room of the first version opens, and the door still remembers", async () => {
  const name = wiki()
  const old = await ticket(name, "user:eve")
  await inside(name, (sql) => {
    lay(sql, name)
    sql.exec("INSERT INTO kicks VALUES ('user:eve', ?)", Date.now())
  })
  await evictDurableObject(stubOf(name))
  expect(await refusal(name, old)).toEqual({
    code: Close.kicked,
    reason: "revoked",
  })
  expect(await refusal(name, await ticket(name, "user:ana"))).toBeNull()
  expect(await seen(name)).toEqual(TODAY)
})

test.each([
  ["no list", []],
  ["only the door's", ["room" as const]],
])(
  "a room that slept with %s gains on waking what is missing",
  async (_, lists) => {
    const name = wiki()
    await inside(name, (sql) => lay(sql, name, { lists }))
    await evictDurableObject(stubOf(name))
    expect(await seen(name)).toEqual(TODAY)
    expect(await refusal(name, await ticket(name, "user:ana"))).toBeNull()
  },
)
