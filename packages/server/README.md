# @netunolabs/relay-server

Netuno Relay in your app's server: it decides who enters a room, answers as the agents, acts in the rooms and, if you want, keeps them in your database. It runs where there are `fetch` and WebCrypto, like Node 22.

```sh
npm install @netunolabs/relay-server
npm install -D @netunolabs/relay
```

This is a whole server, with tickets for the page and one agent:

```js
// app.mjs
import { createServer } from "node:http"
import { createTicketHandler, Relay } from "@netunolabs/relay-server"
import { toNode } from "@netunolabs/relay-server/node"

const relay = new Relay({
  url: process.env.RELAY_URL,
  key: JSON.parse(process.env.RELAY_TICKET_KEY),
  secret: process.env.RELAY_INTERNAL_SECRET,
  callbackSecret: process.env.RELAY_CALLBACK_SECRET,
})

const tickets = createTicketHandler({
  relay,
  kicks: "everywhere",
  // Your session: who makes this request, or null
  authenticate: (request) => ({ person: "user:ana", name: "Ana" }),
  // Your permissions: "write", "read", or null
  levelOf: ({ person }, room) => "write",
})

const callbacks = relay.handler({
  async *turn({ messages }) {
    yield { type: "text", delta: "An agent answers bit by bit. " }
    yield { type: "text", delta: `I read ${messages.length} messages.` }
    yield { type: "finish" }
  },
})

const handler = (request) =>
  new URL(request.url).pathname === "/api/relay/ticket"
    ? tickets(request) // what your page asks
    : callbacks(request) // what the relay asks
createServer(toNode(handler)).listen(3000)
```

Start it together with the relay. The keys arrive in its environment:

```sh
npx @netunolabs/relay start --agent http://127.0.0.1:3000/internal/relay --exec "node app.mjs"
```

On the page, [`ticketFrom`](https://github.com/netunolabs/relay/blob/main/packages/client/README.md#tickets) asks this server for the tickets. The [first page of the project](https://github.com/netunolabs/relay) says what a room is and how to deploy.

| Your server | Use |
| --- | --- |
| Decides who enters, and takes people out | [`createTicketHandler`, `relay.kick`](#give-out-tickets) |
| Posts, tells, shows agents, deletes | [`relay.room`](#act-in-a-room) |
| Writes in the doc | [`editDoc`](#write-in-the-doc) |
| Answers when someone calls an agent | [`relay.handler({ turn })`](#answer-as-an-agent) |
| Keeps the rooms in its own database | [`memoryStore`, `postgresStore`](#keep-the-rooms-in-your-database) |
| Knows that it does all this right | [`checkApi`](#check-your-api) |

| `new Relay(options)` | |
| --- | --- |
| `url` | The URL of the relay. `RELAY_URL` |
| `callUrl` | Where your server calls the relay, if that is another address. With your server in a container of Docker Desktop, and `relay start` on the same computer, it is `http://host.docker.internal:8790`. The tickets keep `url`, which is the address for the page. Default: `url` |
| `key` | The private key that signs the tickets, as an object. `RELAY_TICKET_KEY`, in JSON |
| `secret` | Signs what your server asks of the relay: `room`, `kick`. `RELAY_INTERNAL_SECRET` |
| `callbackSecret` | Checks what the relay asks of your server: `handler`. `RELAY_CALLBACK_SECRET` |

A server that only gives out tickets needs neither secret. The variables come from `start --exec` and, for a server that runs apart, from `npx @netunolabs/relay env`. For the live relay, `npx @netunolabs/relay keys show` prints them. The names are yours to change: `Relay` reads no environment by itself.

## Give out tickets

A ticket lets one person open one connection to one room, for up to 60 seconds. `createTicketHandler` returns a function that takes a `Request` and gives a `Response`. It answers `POST` with `{ room, person }`, where `person` is who the page thinks is signed in.

| Option | |
| --- | --- |
| `authenticate(request)` | Who makes this request, from your session: `{ person, name, session }`, or `null`. `person` is `user:<id>`. `session` is the id of the session, never its token: with it, a kick can reach one session. What you add to the object comes back in the other functions. It runs twice per ticket, so do not cache it: the second time catches someone who signed out midway |
| `levelOf(visitor, room)` | `write`, `read`, or `null` for someone who has no access and for a room that does not exist |
| `kicks` | How you call [`kick`](#kick). `everywhere`: the relay knows the rooms of each person, as in the `none` and `embedded` modes. `rooms`: you give the list, as in the `api` mode |
| `note(visitor, room)` | Only with `rooms`, and required: save that this person can be in this room, before you read the permission |
| `now()` | The time of the database that keeps the permission: a whole number of ms, [like this in Postgres](#postgres). Required with `rooms`. Default with `everywhere`: the clock of this machine |
| `editorVersion` | The same number as in the `RelayRoom` of the page. Without it, the relay believes what the browser says, and a false number locks the doc for the others |

`authenticate`, `levelOf`, `note` and `now` can be `async`.

If the page is on another origin, your server answers the `OPTIONS` request itself and adds the CORS headers: `createTicketHandler` only answers `POST`.

It answers with the ticket, or with a `code` that the client understands:

| Status | `code` | Why |
| --- | --- | --- |
| 400 | `validation` | The body is not `{ room, person }`, or the room has an invalid name |
| 401 | `unauthenticated` | `authenticate` returned `null` |
| 404 | `not_found` | `levelOf` returned `null` |
| 405 | `bad_method` | It was not a `POST` |
| 409 | `conflict` | Another person is signed in, not the one the page thinks |
| 500 | `internal` | One of your functions threw. The error goes to your log |

**The limits per person are yours:** how many tickets, rooms and calls to agents. To refuse someone, throw a 429 `Response` inside `note` or `levelOf`, and the tab waits:

<!-- check server -->
```js
import { createTicketHandler } from "@netunolabs/relay-server"

const asked = new Map()

const limited = (relay, authenticate) =>
  createTicketHandler({
    relay,
    kicks: "everywhere",
    authenticate,
    levelOf: ({ person }) => {
      const count = (asked.get(person) ?? 0) + 1
      asked.set(person, count)
      if (count > 100)
        throw new Response(null, { status: 429, headers: { "retry-after": "60" } })
      return "write"
    },
  })
```

For a request of another shape, `relay.createTicket` makes the ticket alone. It also makes one for an agent that connects by itself, with `agent` and `by` in place of `person`:

<!-- check server -->
```js
const ticket = await relay.createTicket({
  person: "user:ana",
  name: "Ana",
  room: "my-room",
  level: "write",
  iat: Date.now(), // taken before you read the permission
})
// { ticket, url, room, level, expiresAt }
```

### Kick

A permission can change while the person is in the room. Change it in your database, take the time, and kick:

<!-- check server -->
```js
await relay.kick({ who: ["user:ana"], at: Date.now() })
await relay.kick({ who: ["user:ana"], rooms: ["my-room"], at: Date.now() })
```

It closes every connection that entered with a permission read up to `at`, and those of the agents that work for this person. The page asks for another ticket at once, and your server says what is left: nothing, or only `read`.

- **`who`** takes `user:<id>`, `agent:<id>`, `session:<id>` and, with `rooms`, `*` for everyone.
- **Without `rooms`,** the relay looks up the rooms of each person. This is off by default in the `api` mode: there, give the rooms that `note` saved. To kick a session without `rooms`, say whose it is: `{ who: ["session:abc"], person: "user:ana", at }`.
- **If some room did not answer,** `kick` tries again, and then throws a `RelayError` with those rooms in `failed`. Call it again with them and the same `at`.
- **With a time limit,** as in a serverless function, give a `signal`. It ends the call in time:

  <!-- check server -->
  ```js
  const change = { who: ["user:ana"], rooms: ["my-room"], at: Date.now() }
  await relay.kick(change, { signal: AbortSignal.timeout(8_000) })
  ```

  Then `kick` throws a `RelayError` with the code `timeout`, and `failed` has the rooms it did not reach. In the next run, call it again with them and the same `at`. If `failed` is empty, nobody knows which rooms were left: repeat the same call.
- **Use a queue.** If your process dies between the change and the kick, the person stays in the room until the connection expires, in about an hour. Save the kick in the same transaction as the change.

`iat` and `at` need the same clock, and a whole number of ms. With more than one machine, take both from the database, like the `now` of the [Postgres sample](#postgres).

## Act in a room

`relay.room(name)` only chooses the room: no request goes out until you call something in it. An invalid name throws at once.

<!-- check server -->
```js
const room = relay.room("my-room")
const agent = { actor: "agent:reviewer", by: "user:ana", iat: Date.now() }

await room.showAgent({ ...agent, name: "Reviewer", presence: { status: "reading" } })
await room.conversation("general").post({ ...agent, text: "Done" })
await room.broadcast({ type: "changed" })
await room.hideAgent(agent)

const people = await room.getPeople()
const { text } = await room.getDoc()
```

Who writes comes in three fields. `actor` is `user:<id>`, `agent:<id>` or, in a message, `system:<id>` for the app itself. `by` is the person that an agent acts for. `iat` is the time before you read the permission: if the person was kicked after it, the room refuses the call with `revoked`.

| `room` | |
| --- | --- |
| `broadcast(event, { to })` | Sends an event to whoever is in the room now, or only to the names in `to`. It is not kept |
| `showAgent({ actor, by, iat, name, presence, typing, level, ttlMs })` | Shows an agent among the people, with no connection. It disappears after `ttlMs`, from 1 s to 1 h. Default: 30 s. `typing` is the name of the conversation where it is writing, and `null` turns that off. `level` is `write`, the default, or `read`. Call it again to renew the time or change something: what you leave out stays, the keys of `presence` add up, and a `null` takes one out |
| `hideAgent({ actor, by, iat })` | Takes the agent out now |
| `getPeople()` | Everyone in the room, one entry per person or agent, as in the `usePeople` of the page. Someone who lost the network can stay in the list for a few minutes |
| `conversation(name)` | A conversation, below |
| `getDoc()` | The doc as it is now: `{ seq, editor, data, text }`. `text` has the plain text of each field, and `data` is the Yjs update in base64 |
| `deleteDoc()` | Deletes the doc, and the room goes on |
| `delete({ at })` | Kicks everyone and deletes the room, with everything in it |
| `setEditorVersion(version)` | The lowest editor version that may write in the doc |
| `resume(block)` | Starts again a [delivery that stopped](#keep-the-rooms-in-your-database), after you fixed the data. Without a block, the whole room |
| `ask(action, payload)` | An action with no method here, like `info`, to diagnose a room |

| `room.conversation(name)` | |
| --- | --- |
| `post({ actor, by, iat, text, to, id })` | Adds a message, and calls up to 3 agents in `to`. In place of `text` it takes `parts`. With an `id` of yours you can send it again after an error, and it enters only once |
| `getState()` | The last messages, the answers in progress and the queue, now |
| `getMessages({ before, max })` | The messages before a `seq`, or the last ones: 50, or up to 200 with `max`. Only in the `embedded` mode. In `api`, your database has them |
| `setAgents(agents)` | Up to 3 agents that every message from a person calls, without a `to` |
| `delete()` | Deletes the conversation, and the room goes on |

In the `api` mode, `delete`, `deleteDoc` and `setAgents` come after the same change [in your database](#keep-the-rooms-in-your-database).

## Write in the doc

`editDoc` changes the doc of a room through your server, for an agent or for an import. Install Yjs:

```sh
npm install yjs
```

<!-- check server -->
```js
import { editDoc } from "@netunolabs/relay-server/doc"
import * as Y from "yjs"

const who = { actor: "agent:reviewer", by: "user:ana", iat: Date.now() }
const edit = { ...who, name: "Reviewer", editorVersion: 1 }

await editDoc(relay.room("my-doc"), edit, (doc) => {
  const line = new Y.XmlElement("paragraph")
  doc.getXmlFragment("body").push([line]) // the field of `useDocExtension`
  line.push([new Y.XmlText("Reviewed.")])
})
```

- **`change` can run again,** with the doc as it is then, if someone wrote in the meantime. Touch only the document in it.
- **`editorVersion`** is the version of the editor whose blocks this code knows: the same number as on the page.
- **`name` and `presence`** are what the others see while it writes.
- **`op`** is an id of yours: the same edit, sent again, enters only once.
- **Join the changes.** Each call spends one of the thousand Yjs clients that a person has in a room each day.

## Answer as an agent

When a message calls an agent, the relay asks your server: `POST <your URL>/turn`. The URL is the `--agent` of `start` and, live, the `agentUrl` of the config. In the `api` mode it is the same as for the rest, the `callbackUrl`.

`relay.handler({ turn })` returns a function that takes a `Request` and gives a `Response`, and checks the signature by itself. `turn` gets the request and a signal, and yields the answer line by line. Everyone in the room sees it while it arrives:

<!-- check server -->
```js
import { questionsOf } from "@netunolabs/relay-server"

async function* turn(request, signal) {
  const asked = questionsOf(request)
  const questions = request.messages.filter(({ id }) => asked.includes(id))
  const search = { type: "data", id: "search-1", name: "tool" }
  yield { ...search, data: { state: "running" } }
  const found = await find(questions, signal)
  yield { ...search, data: { state: "done", found: found.length } }
  yield { type: "text", delta: `I found ${found.length} pages.` }
  yield { type: "finish" }
}

const find = async (questions, signal) =>
  signal.aborted ? [] : questions.map(({ id }) => id)
```

| In the request | |
| --- | --- |
| `room`, `conversation` | Where the question is |
| `agent`, `by` | Which agent, and who called it. Whether this person may call this agent is your decision: the relay only delivers |
| `turn` | The id of the answer, which becomes the id of the message. The same request can come twice: do not charge twice |
| `messages` | The last messages of the conversation, up to 50. In the `api` mode, only what your database does not have yet |
| `replyTo`, `answers` | The questions. A message that waited in the queue joins the next answer, so there can be more than one: `questionsOf(request)` returns their ids |
| `after` | The last `mark`, when the relay comes back to an answer that dropped |

| Line | |
| --- | --- |
| `{ type: "text", delta }` | More text |
| `{ type: "data", id, name, data }` | A part of your own, like a tool call. The same `id` replaces what was there |
| `{ type: "finish", parts }` | The end. With `parts`, they take the place of everything said so far |
| `{ type: "error", code }` | The end, with an error: the page gets the `code` in the `reason` of the message |
| `{ type: "mark", cursor }` | The relay can come back to this point. Without a mark, a dropped connection ends the answer |

**To refuse,** return `{ code: "no_credit" }`. The page gets the code in the `reason` of the message. With `{ code: "unavailable" }` the relay tries two more times, but only from a plain `async` function: a generator has already begun to answer. That function can check first, and then hand over to the generator:

<!-- check server -->
```js
async function turn(request) {
  if (request.by === "user:bia") return { code: "no_credit" }
  if (!(await isUp())) return { code: "unavailable" }
  return answer(request)
}

async function* answer({ messages }) {
  yield { type: "text", delta: `I read ${messages.length} messages.` }
  yield { type: "finish" }
}

const isUp = async () => true // your model answers
```

- **When the same `turn` comes twice,** do not start the agent again. Save the id under a unique key before you call the model. If it was already there, give back the lines you kept, or return `{ code: "repeated" }`. Before you refuse with `unavailable`, delete the id: the relay asks for the same `turn` again.
- **When someone stops the answer,** the `signal` aborts: pass it to the model.
- **A slow agent needs nothing special.** The handler sends a `ping` every 15 s. An answer can take up to an hour.
- **To survive a deploy or a drop,** send a `mark` from time to time, with a `cursor` of up to 512 characters, and keep the agent working when the signal aborts. The relay calls `turn` again with the cursor in `after`: go on from there. With more than one machine, that call can reach another one.
- **An answer with nothing in it** leaves no message.

## Keep the rooms in your database

By default the relay keeps the rooms. In the `api` mode your server does, and the relay calls it to load a room and to save what happened. Then the messages and the docs are where you already have search, backups and permissions.

This server keeps everything in memory, to try it:

```js
// server.mjs
import { createServer } from "node:http"
import { createTicketHandler, Relay } from "@netunolabs/relay-server"
import { memoryStore } from "@netunolabs/relay-server/memory"
import { toNode } from "@netunolabs/relay-server/node"

const relay = new Relay({
  url: process.env.RELAY_URL,
  key: JSON.parse(process.env.RELAY_TICKET_KEY),
  secret: process.env.RELAY_INTERNAL_SECRET,
  callbackSecret: process.env.RELAY_CALLBACK_SECRET,
})

const grants = []
const tickets = createTicketHandler({
  relay,
  kicks: "rooms",
  authenticate: (request) => ({ person: "user:ana", name: "Ana" }),
  // In this order: save where the person can be, take the time, read the permission
  note: ({ person }, room) => grants.push({ person, room }),
  now: () => Date.now(),
  levelOf: ({ person }, room) => "write",
})

async function* turn({ messages }) {
  yield { type: "text", delta: `I read ${messages.length} messages.` }
  yield { type: "finish" }
}
const callbacks = relay.handler({ ...memoryStore(), turn })

const handler = (request) =>
  new URL(request.url).pathname === "/api/relay/ticket"
    ? tickets(request)
    : callbacks(request)
createServer(toNode(handler)).listen(3000)
```

```sh
npx @netunolabs/relay start --api http://127.0.0.1:3000/internal/relay --exec "node server.mjs"
```

### Postgres

The tables start with `realtime_`. Run `schema` once, or copy `node_modules/@netunolabs/relay-server/dist/postgres/schema.sql` to your migrations: it is safe to run again. The driver is yours. With [`pg`](https://node-postgres.com):

<!-- check server -->
```js
import { postgresStore, schema } from "@netunolabs/relay-server/postgres"
import pg from "pg"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
// Without these two, a restart of the database ends the process
pool.on("error", (error) => console.error(error.message))
pool.on("connect", (client) => client.on("error", () => {}))

const queryIn = (db) => async (text, values, name) =>
  (await db.query({ text, values, name })).rows

async function transaction(work) {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const result = await work(queryIn(client))
    await client.query("commit")
    client.release()
    return result
  } catch (error) {
    client.release(true) // closes the connection, and the transaction with it
    throw error
  }
}

await pool.query(schema)
const store = postgresStore({ query: queryIn(pool), transaction })
```

Then use `relay.handler({ ...store, turn })`. The transactions count on `read committed`, the default of Postgres.

The `now` of the tickets, and the `at` of `kick`, come from the same database. `floor` makes the number whole, and `float8` makes `pg` return a number instead of a text:

<!-- check server: pool -->
```js
const now = async () => {
  const time = "select floor(extract(epoch from clock_timestamp()) * 1000)::float8 as ms"
  return (await pool.query(time)).rows[0].ms
}
```

| Table | |
| --- | --- |
| `realtime_entries` | A message is one row, and so is what one person wrote in the doc in up to 2 s. The message is JSON in `data`: read it with `convert_from(data, 'utf8')::json`, or save the text in a table of yours with the `sync` below |
| `realtime_snapshots` | The plain text of each field of a doc, for your search |
| `realtime_versions` | A whole copy of a doc each time it is quiet for 10 minutes, for a history of versions. Nothing removes the old ones: delete the rows you do not want |

### What the store does

The first three are what the relay calls. The others are for you:

| Method | |
| --- | --- |
| `state`, `sync`, `snapshot` | Load a room, save what happened, save the doc whole |
| `append(batch)` | The same as `sync`, and also tells which entries are new |
| `getMessages(room, conversation, { before, max })` | The messages in order, for the [older pages](https://github.com/netunolabs/relay/blob/main/packages/client/README.md#conversations) of the screen |
| `setConversationAgents(room, conversation, agents)` | The agents that every message calls |
| `deleteRoom(room)`, `deleteDoc(room)`, `deleteConversation(room, conversation)` | Delete, for good |
| `deletedAt(room, block)` | When it was deleted, or `null` |

**To do something with each new message,** put your own `sync` over the one of the store:

<!-- check server -->
```js
import { messageOf } from "@netunolabs/relay-server"

const watched = (store, onMessage) => ({
  ...store,
  async sync(batch) {
    const { answer, fresh } = await store.append(batch)
    for (const entry of fresh) {
      const message = messageOf(entry)
      if (message) onMessage(batch.room, message)
    }
    return answer
  },
})
```

**To delete, the database comes first,** and then the relay. The other way around, someone could load the room again in between:

<!-- check server: store -->
```js
await store.deleteRoom("my-room")
await relay.room("my-room").delete({ at: Date.now() })
```

The same goes for `deleteDoc`, `deleteConversation` and `setConversationAgents`, each before the method of the same kind in the room.

If your server is down, the open rooms go on, keep what they could not save, and the relay tries again until it can. If the database no longer matches what a room has, the delivery of that room stops, and the log of the relay says `outbox-stopped`. Fix the data, and call `room.resume()`.

For another database, write the same methods. `memoryStore` is the shortest example, and `judge` says what to answer to a batch.

**To go live,** put `"upstream": "api"` and your `callbackUrl` in `netuno-relay.json` [before the first deploy](https://github.com/netunolabs/relay/blob/main/docs/deploy.md#if-your-database-keeps-the-rooms). Without them the live relay keeps the rooms itself, and nothing reaches your database.

## Check your API

`checkApi` calls your server the way the relay does, and says which rules it follows:

```js
// check.mjs
import { checkApi } from "@netunolabs/relay-server/testing"

const results = await checkApi({
  url: "http://127.0.0.1:3000/internal/relay",
  callbackSecret: process.env.RELAY_CALLBACK_SECRET,
  turn: { agent: "agent:writer", by: "user:ana" },
})
for (const { outcome, what, why = "" } of results) console.log(outcome, what, why)
if (results.some(({ outcome }) => outcome === "failed")) process.exitCode = 1
```

With the server running:

```sh
npx @netunolabs/relay env >> .env.local
node --env-file=.env.local check.mjs
```

Each result has a `name`, a `what`, an `outcome` (`ok`, `failed` or `skipped`) and a `why`. It saves real rooms, named `check:…`: use a test database.

| Option | |
| --- | --- |
| `url`, `callbackSecret` | Required. To check the live server, use its URL and the `RELAY_CALLBACK_SECRET` of `npx @netunolabs/relay keys show` |
| `mode` | `api`, the default, or `embedded`, for a server that only has the agents |
| `room()` | A new room name that your app accepts. Default: `check:<uuid>` |
| `conversation` | The conversation that the check writes in. Default: `check` |
| `people` | Who writes in the rooms, if your app accepts only who it knows: two `user:<id>` and an `agent:<id>`. Default: `user:check-0`, `user:check-1` and `agent:check` |
| `doc` | `false` if your app keeps only conversations: the rules of the doc are skipped. Default: `true` |
| `deleteRoom(room)` | Deletes a room in your database. Without it, the rule of the deleted room is skipped |
| `turn` | `{ agent, by, text, isWorking, starts }`: an agent that takes a few seconds, and who may call it. Without `turn`, the rules of the agent are skipped |
| `turn.isWorking(turn)` | If the agent still works on this turn. Without it, the rule of the cut is skipped |
| `turn.starts(turn)` | How many times the agent has started, for this turn or in all. Without it, the check cannot tell if a turn that comes again, whole or with `after`, is charged twice: those two rules are skipped |
| `fetch(request)` | How to call the API. Give a handler here to check it with no server |

To refuse a call with a bad signature, of another version or too large, any status but 200 will do, with any body. Only a deleted room needs the exact answer, a 404 with `{"code":"not_found"}`.

It does not check your limits per person, nor the agents of `setConversationAgents`.

## Express, Fastify and others

`toNode(handler)` turns a handler into a listener of `node:http`. In a framework that already works with `Request` and `Response`, use the handlers as they are: `export const POST = tickets`.

The relay signs the body as it leaves. Whoever reads it before breaks the signature. So in Express, `toNode` comes before `express.json()`:

<!-- check server -->
```js
import express from "express"
import { toNode } from "@netunolabs/relay-server/node"

function expressApp(tickets, callbacks) {
  const app = express()
  app.use("/internal/relay", toNode(callbacks))
  app.post("/api/relay/ticket", toNode(tickets))
  app.use(express.json())
  return app
}
```

Fastify reads the JSON by itself, so the routes go in a plugin that does not:

<!-- check server -->
```js
import Fastify from "fastify"
import { toNode } from "@netunolabs/relay-server/node"

function fastifyApp(tickets, callbacks) {
  const fastify = Fastify()
  fastify.register(async (scope) => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser("*", (_request, _body, done) => done(null))
    const serve = (handler) => (request, reply) => {
      reply.hijack()
      return toNode(handler)(request.raw, reply.raw)
    }
    scope.all("/internal/relay/*", serve(callbacks))
    scope.post("/api/relay/ticket", serve(tickets))
  })
  return fastify
}
```

If something read the body before, `toNode` answers 500 and your log says what to change. `toNode(handler, { maxBytes })` limits the body. Default: 12 MB, the size of the largest doc.

## Errors

Every error of this package is a `RelayError`, with a `code` and the HTTP `status`. A room name, a `ttlMs` or a ticket argument that is wrong throws `bad_request` at once, and says why. The relay refuses the others with the same code, without saying which argument it was.

<!-- check server -->
```js
import { RelayError } from "@netunolabs/relay-server"

async function say(relay, text) {
  const iat = Date.now()
  try {
    await relay.room("my-room").conversation("general").post({ actor: "user:ana", iat, text })
  } catch (error) {
    if (!(error instanceof RelayError)) throw error
    console.error(error.code, error.status, error.message)
  }
}
```

With `status: 0`, the `code` is `unreachable` or `timeout`: nothing answered, or it was not the relay. Check the `url`. The other codes come from the relay, and [the page of limits and errors](https://github.com/netunolabs/relay/blob/main/docs/limits-and-errors.md#statuses) says what each one means and what to do. `failed` has the rooms that a [`kick`](#kick) missed.

Each call has 20 s. What passes by itself, like a network failure or a 5xx, is tried up to 3 more times within them. `broadcast` and `showAgent` are not tried again: a second one could show twice, or undo the next.

`kick` insists more, because someone who lost access must leave: up to 8 tries of 20 s for each group of rooms. In a function with a time limit, [give it a `signal`](#kick).

## The protocol

`@netunolabs/relay-server/protocol` has the frames, the codes, the signature and the ticket without the `Relay` around them. It is for a fake room in your tests, or for a client in another shape: the types `InitFrame`, `PeopleFrame`, `ConversationFrame`, `MessageFrame` and the rest, with the types inside them, the limits `MAX_STATE_CHARS`, `MAX_POST_CHARS` and `MAX_CALL_BYTES`, and the functions that read and sign, like `readCall` and `signedHeaders`.

<!-- check server -->
```js
import { newKey, signTicket, verifyTicket } from "@netunolabs/relay-server/protocol"

const url = "http://127.0.0.1:8790"
const { publicJwk, privateJwk } = await newKey("test")
const iat = Date.now()
const claims = {
  jti: crypto.randomUUID(),
  sub: "user:ana",
  name: "Ana",
  room: "my-room",
  iat,
  exp: iat + 60_000,
}

const ticket = await signTicket({ ...claims, level: "write" }, privateJwk, url)
const known = await verifyTicket(ticket, JSON.stringify({ keys: [publicJwk] }), url)
console.log(known?.sub) // user:ana, or null for a ticket that is not valid
```

| Import | What is in it |
| --- | --- |
| `@netunolabs/relay-server` | `Relay`, `createTicketHandler`, `RelayError` and the types |
| `@netunolabs/relay-server/node` | `toNode` |
| `@netunolabs/relay-server/doc` | `editDoc`. Needs `yjs` |
| `@netunolabs/relay-server/memory` | `memoryStore`, for tests. It also has `block`, `blocks` and `clear`, to look inside |
| `@netunolabs/relay-server/postgres` | `postgresStore` and `schema` |
| `@netunolabs/relay-server/testing` | `checkApi` |
| `@netunolabs/relay-server/protocol` | The frames, the codes, the signature and the ticket |

## License

[MIT](https://github.com/netunolabs/relay/blob/main/LICENSE).
