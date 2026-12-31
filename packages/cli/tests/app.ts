import { createServer } from "node:http"
import { messageOf, Relay } from "@netunolabs/relay-server"
import { memoryStore } from "@netunolabs/relay-server/memory"
import { toNode } from "@netunolabs/relay-server/node"

// The app that uses the relay, as `--exec` runs it: it knows only what is in the environment.
const env = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`missing ${name}`)
  return value
}

const relay = new Relay({
  ...{ url: env("RELAY_URL"), key: JSON.parse(env("RELAY_TICKET_KEY")) },
  secret: env("RELAY_INTERNAL_SECRET"),
  callbackSecret: env("RELAY_CALLBACK_SECRET"),
})
const store = memoryStore()
const handle = toNode(relay.handler(store))

/** What the conversations delivered to this app. */
const kept = (): string => {
  const rows = store
    .blocks()
    .flatMap(({ room, block }) => [...store.block(room, block).rows.values()])
  return JSON.stringify(rows.map(messageOf))
}

createServer((req, res) => {
  if (req.url === "/quit") process.exit(7)
  if (req.url === "/kept") return void res.end(kept())
  handle(req, res)
}).listen(Number(env("PORT")), "127.0.0.1")
process.once("SIGTERM", () => {
  process.stdout.write("the app closed\n")
  process.exit(0)
})
