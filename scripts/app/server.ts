import { createServer } from "node:http"
import { parseConfig, type RelayConfig } from "@netunolabs/relay/config"
import { wranglerFor } from "@netunolabs/relay/worker"
import {
  createTicketHandler,
  type Level,
  type Person,
  Relay,
  type RelayOptions,
  type Written,
} from "@netunolabs/relay-server"
import { editDoc } from "@netunolabs/relay-server/doc"
import { memoryStore } from "@netunolabs/relay-server/memory"
import { toNode } from "@netunolabs/relay-server/node"
import { postgresStore, schema } from "@netunolabs/relay-server/postgres"
import { checkApi, type RuleResult } from "@netunolabs/relay-server/testing"

declare const options: RelayOptions
const relay = new Relay(options)

const ticket = createTicketHandler({
  relay,
  kicks: "everywhere",
  authenticate: () => ({ person: "user:ana", name: "Ana" }),
  levelOf: (): Level => "write",
})
createServer(toNode(ticket))
createServer(toNode(relay.handler(memoryStore())))

export const store = postgresStore({
  query: async () => [],
  transaction: (work) => work(async () => []),
})
export const tables: string = schema
const room = relay.room("room")
export const people: Promise<Person[]> = room.getPeople()
export const posted: Promise<Written> = room.conversation("chat").post({
  ...{ actor: "agent:echo", by: "user:ana", iat: Date.now(), text: "hi" },
})
export const edit = editDoc(
  room,
  { actor: "user:ana", iat: Date.now(), name: "Ana", editorVersion: 1 },
  (doc) => void doc.getXmlFragment("default"),
)
export const rules: Promise<RuleResult[]> = checkApi({
  url: "http://127.0.0.1:3000",
  callbackSecret: "secret",
})
const config: RelayConfig = parseConfig("{}")
export const { name } = wranglerFor({ ...config, upstream: "embedded" })
