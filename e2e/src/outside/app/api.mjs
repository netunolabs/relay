import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { parseEnv } from "node:util"
import {
  conversationIn,
  postIn,
  RelayClient,
  ticketFrom,
} from "@netunolabs/relay-client"
import { createTicketHandler, Relay } from "@netunolabs/relay-server"
import { editDoc } from "@netunolabs/relay-server/doc"
import { memoryStore } from "@netunolabs/relay-server/memory"
import { toNode } from "@netunolabs/relay-server/node"
import { checkApi } from "@netunolabs/relay-server/testing"
import * as Y from "yjs"

const { RELAY_PORT = "8790", PORT = "3000" } = process.env
const BIN = "node_modules/.bin/relay"
const HERE = `http://127.0.0.1:${PORT}`
const CALLBACKS = `${HERE}/internal/relay`
const [ROOM, CHAT] = ["team:42", "general"]

const say = (line) => process.stdout.write(`${line}\n`)

async function until(read, what) {
  for (const end = Date.now() + 20_000; Date.now() < end; ) {
    const got = await read()
    if (got) return got
    await new Promise((done) => setTimeout(done, 20))
  }
  throw new Error(`did not arrive in time: ${what}`)
}

/** Starts the relay in `api` mode, which asks this process for everything. */
async function startRelay(...more) {
  const args = ["start", "--port", RELAY_PORT, "--api", CALLBACKS, "--fast"]
  const relay = spawn(BIN, [...args, ...more], {
    stdio: ["ignore", "pipe", "inherit"],
  })
  process.once("exit", () => relay.kill())
  let said = ""
  relay.stdout.on("data", (piece) => {
    said += piece
  })
  await until(() => {
    if (relay.exitCode !== null) throw new Error(`the relay crashed: ${said}`)
    return said.includes("The relay is live")
  }, "the relay")
  return async () => {
    relay.kill()
    const [code] = await once(relay, "close")
    if (code !== 0) throw new Error(`the relay exited with ${code}: ${said}`)
  }
}

let stopRelay = await startRelay()
const keys = parseEnv(execFileSync(BIN, ["env"], { encoding: "utf8" }))
const relay = new Relay({
  url: keys.RELAY_URL,
  key: JSON.parse(keys.RELAY_TICKET_KEY),
  secret: keys.RELAY_INTERNAL_SECRET,
  callbackSecret: keys.RELAY_CALLBACK_SECRET,
})

const store = memoryStore()
/** Who may enter, and the rooms where each one may already be. */
const allowed = new Set(["user:ana", "user:bia"])
const grants = new Map()
/** The turns the agent still works on, and all that it started. */
const working = new Set()
const started = []

async function* answer(turn, signal) {
  working.add(turn)
  try {
    for (const delta of ["Noted", ", ", "and ", "kept."]) {
      if (signal.aborted) return
      yield { type: "text", delta }
      await new Promise((done) => setTimeout(done, 200))
    }
    yield { type: "finish" }
  } finally {
    working.delete(turn)
  }
}

function turn({ turn }, signal) {
  if (started.includes(turn)) return { code: "repeated" }
  started.push(turn)
  return answer(turn, signal)
}

const callbacks = toNode(relay.handler({ ...store, turn }))
const tickets = toNode(
  createTicketHandler({
    relay,
    kicks: "rooms",
    // In a real app, the session says this.
    authenticate({ headers }) {
      const user = headers.get("x-user")
      return user && { person: `user:${user}`, name: user }
    },
    note: ({ person }, room) =>
      grants.set(person, new Set([...(grants.get(person) ?? []), room])),
    now: () => Date.now(),
    levelOf: async ({ person }, room) =>
      allowed.has(person) && !(await store.deletedAt(room)) ? "write" : null,
  }),
)
const server = createServer((req, res) =>
  req.url === "/ticket" ? tickets(req, res) : callbacks(req, res),
).listen(Number(PORT), "127.0.0.1")
await once(server, "listening")

/** A tab of someone, without a screen. */
function open(user) {
  const person = `user:${user}`
  const headers = { "x-user": user }
  const client = new RelayClient({
    ticket: ticketFrom(`${HERE}/ticket`, person, { headers }),
  })
  const room = client.room(ROOM)
  room.subscribe(() => {})
  const chat = conversationIn(room.it, CHAT)
  chat.subscribe(() => {})
  return {
    room: room.it,
    said: () => chat.it.get().messages.map(({ parts }) => parts[0].text),
    others: () => {
      const { people } = room.it.get()
      return people.filter(({ isMe }) => !isMe).map(({ name }) => name)
    },
    status: () => room.it.get().status,
    close: () => client.close(),
  }
}

const ANSWER = "Noted, and kept."
const isAnswered = (tab) => () => tab.said().includes(ANSWER)
const isOut = (tab) => () => tab.status().reason === "not_found"
const words = (state) => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Buffer.from(state.data, "base64"))
  return doc.getXmlFragment("default").toString()
}

const [ana, bia] = [open("ana"), open("bia")]
await until(() => ana.others().includes("bia"), "Ana seeing Bia")
say("ok  two people enter with a ticket from the API")

postIn(ana.room, CHAT, { text: "keep this", to: ["agent:file"] })
await until(isAnswered(bia), "Bia reading the agent's answer")
const kept = () => store.getMessages(ROOM, CHAT)
await until(async () => (await kept()).length === 2, "the kept conversation")
say("ok  the question and the answer reach the API")

const permit = {
  actor: "user:ana",
  name: "ana",
  iat: Date.now(),
  editorVersion: 1,
}
const there = relay.room(ROOM)
await editDoc(there, permit, (doc) => {
  doc.getXmlFragment("default").push([new Y.XmlText("Once upon a time")])
})
await until(() => store.block(ROOM, "doc").last, "the kept doc")
say("ok  the server writes in the doc, and the API keeps it")

await stopRelay()
// The rooms disappear from the relay: what comes back can only come from the API.
stopRelay = await startRelay("--reset")
const late = open("ana")
await until(isAnswered(late), "the conversation back from the API")
const text = words(await there.getDoc())
if (!text.includes("Once upon a time"))
  throw new Error(`the doc came back as "${text}"`)
say("ok  a lost room comes back whole from the API")

await until(() => ana.others().includes("bia"), "Bia coming back")
allowed.delete("user:bia")
const rooms = [...grants.get("user:bia")]
await relay.kick({ who: ["user:bia"], rooms, at: Date.now() })
await until(isOut(bia), "Bia leaving")
await until(() => !ana.others().includes("bia"), "Ana seeing Bia leave")
say("ok  whoever loses access leaves at once")

await store.deleteRoom(ROOM)
await there.delete({ at: Date.now() })
await until(isOut(ana), "Ana leaving the deleted room")
for (const tab of [ana, bia, late]) tab.close()
say("ok  a deleted room closes for everyone")

const results = await checkApi({
  url: CALLBACKS,
  callbackSecret: keys.RELAY_CALLBACK_SECRET,
  deleteRoom: store.deleteRoom,
  turn: {
    agent: "agent:file",
    by: "user:ana",
    isWorking: (turn) => working.has(turn),
    starts: () => started.length,
  },
})
// This agent sends no marks, so nothing goes on after a drop.
const broken = results.filter(
  ({ name, outcome }) => outcome !== "ok" && name !== "turn-after",
)
if (broken.length || !results.length)
  throw new Error(`checkApi failed: ${JSON.stringify(broken, null, 2)}`)
say(`ok  the ${results.length} rules of checkApi`)

await stopRelay()
server.close()
server.closeAllConnections()
