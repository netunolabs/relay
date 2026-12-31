import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { after, test } from "node:test"
import { newKey } from "@netunolabs/relay-contract/keys"
import { checkApi } from "@netunolabs/relay-server/testing"
import { Api, type ApiOptions } from "../src/api/api.ts"
import { openDatabase } from "../src/api/database.ts"
import { HANDLER } from "../src/api/routes.ts"

const { privateJwk: key } = await newKey("test")
const callbackSecret = "api"
const agent = "agent:writer"

type Database = Pick<ApiOptions, "store" | "access" | "tree">

const closing: (() => Promise<unknown>)[] = []
after(async () => {
  for (const close of closing.reverse()) await close()
})

/** An empty relay: an API with only the agents reads the conversation there, and asks who still listens. */
async function blankRelay() {
  const server = createServer((req, res) => {
    req.resume()
    res.end(JSON.stringify({ messages: [], answering: [] }))
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  closing.push(async () => server.close())
  const { port } = server.address() as AddressInfo
  return `http://127.0.0.1:${port}`
}

/** The rules that the reference API breaks. */
async function failing(mode: "api" | "embedded", database: Database = {}) {
  const api = await new Api({
    ...{ relayUrl: await blankRelay(), key, secret: "room", callbackSecret },
    ...{ mode, ...database },
  }).listen()
  closing.push(() => api.close())
  const results = await checkApi({
    ...{ url: api.url + HANDLER, callbackSecret, mode },
    deleteRoom: api.store.deleteRoom,
    turn: {
      ...{ agent, by: "user:ana", text: "/talk 2" },
      isWorking: () => api.cast.ended(agent) === "",
      starts: () => api.cast.started(agent),
    },
  })
  const broken = results.filter(({ outcome }) => outcome !== "ok")
  // The last turn is the one that is cut: the room ends it, not its own time.
  if (!broken.length) assert.equal(api.cast.ended(agent), "room")
  return broken
}

test("the reference API keeps the contract, with everything in memory", async () => {
  assert.deepEqual(await failing("api"), [])
})

test("an API with only the agents keeps its part", async () => {
  assert.deepEqual(await failing("embedded"), [])
})

const { RELAY_E2E_DB: at } = process.env

test("with Postgres, too", {
  skip: !at && "RELAY_E2E_DB is missing",
}, async () => {
  const { pool, ...database } = await openDatabase({ connectionString: at })
  closing.unshift(() => pool.end())
  assert.deepEqual(await failing("api", database), [])
})
