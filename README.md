# Netuno Relay

Realtime rooms for your app: who is here, a doc that people edit together, and conversations where agents answer bit by bit. It runs on your computer with one command, and live it is a Worker in your own Cloudflare account, with one Durable Object per room.

## Start in one minute

You need Node 22.19 or newer and a React 19.2 app. This makes a new one, with the relay in it:

```sh
npm create vite@latest my-app -- --template react-ts --no-interactive
cd my-app
npm install @netunolabs/relay-client
npm install -D @netunolabs/relay
```

Replace `src/App.tsx` with this page:

```tsx
// src/App.tsx
import { devTicket } from "@netunolabs/relay-client"
import {
  RelayProvider,
  RelayRoom,
  useConversation,
  usePeople,
} from "@netunolabs/relay-client/react"

const ticket = devTicket("http://127.0.0.1:8790")

export function App() {
  return (
    <RelayProvider ticket={ticket}>
      <RelayRoom id="my-room">
        <Page />
      </RelayRoom>
    </RelayProvider>
  )
}

function Page() {
  const people = usePeople()
  const { messages, answering, post } = useConversation("general")
  const ask = () => post({ text: "Hi!", to: ["agent:echo"] })
  return (
    <main>
      <h1>Here now: {people.map(({ name }) => name).join(", ")}</h1>
      {[...messages, ...answering].map(({ id, parts }) => (
        <p key={id}>{parts.map((part) => part.type === "text" && part.text)}</p>
      ))}
      <button type="button" onClick={ask}>
        Say hi to the agent
      </button>
    </main>
  )
}

export default App
```

Start the relay and the app together:

```sh
npx @netunolabs/relay start --exec vite
```

Open the URL that Vite prints in two new tabs. Each tab enters as a person, and an example agent answers both. There is no account, no database and no server to set up. A duplicated tab is still the same person, so open a new one. If npm warns that the install script of `workerd` did not run, ignore it: the relay does not need it.

**Always write the whole name, `npx @netunolabs/relay`.** Without the scope, `relay` on npm is another package. In a `package.json` script, with the package installed, `relay` is enough.

For a whole app to copy, see the [React example](examples/react/): cursors, a shared doc in Tiptap, a conversation, and a screen for each state of the connection.

## What a room has

A room has a free name, like `wiki:acme:42`, and is created the first time someone enters it. It holds what your app uses:

| | What it is | On the page | On your server | Kept? |
| --- | --- | --- | --- | --- |
| **Presence** | Who is in the room, and what each tab shares: any small JSON. The server can show agents too | `usePeople`, `usePresence`, `room.share` | `room.getPeople`, `room.showAgent` | No |
| **Events** | Something that just happened, for everyone or for some people | `useRoomEvent`, `room.broadcast` | `room.broadcast` | No |
| **The doc** | A Yjs document with one or more fields, each with its own editor. Every edit has an author | `useDocExtension`, for Tiptap | `editDoc`, `room.getDoc` | Yes |
| **Conversations** | One or more, each with a name. The room asks the agent, and shows the answer to everyone while it arrives | `useConversation` | `room.conversation(name).post` | Yes |

Three verbs say how long something lasts. You `share` what is true while you are here, `broadcast` what just happened, and `post` what should stay.

One rule decides the names: people with the same access share a room. Different access, different room.

## How the pieces fit

```text
  +------------------+   1. may I enter?   +--------------------+
  | your page        | ------------------> | your app's server  |
  |   relay-client   | <------------------ |   relay-server     |
  +------------------+      2. ticket      +--------------------+
           ^                                         ^
           | 3. WebSocket, opened                    | 4. signed calls,
           |    with the ticket                      |    in both directions
           v                                         v
  +-------------------------------------------------------------+
  | the relay: one Worker, one Durable Object per room          |
  |   relay start on your computer, relay deploy on Cloudflare  |
  +-------------------------------------------------------------+
```

1. The page asks your server for a ticket. Your server knows the session and the permissions.
2. The ticket says who enters, which room, and whether they can write. It is valid for one connection, for up to 60 seconds.
3. The page opens the room with the ticket. When the connection drops, the client asks for another ticket and comes back by itself.
4. Your server posts, broadcasts, shows agents and kicks people. The relay calls your server when an agent has to answer and, in `api` mode, to load and save the rooms.

On your computer `relay start` gives out the tickets, so you can begin without steps 1 and 2.

## Who keeps the rooms

| Mode | Who keeps them | What works |
| --- | --- | --- |
| `none` | Nobody | Presence and events |
| `embedded`, the default | The relay | Everything, with no database. Agents answer at a URL of yours |
| `api` | Your database, through your server | Everything. The content stays where you already have search, backups and permissions |

Try one with `npx @netunolabs/relay start --mode none`. You can [change the mode later](docs/change-mode.md).

## Look inside, and make it fail

```sh
npx @netunolabs/relay inspect
```

![The inspect screen: the frames of a room on the left, and the buttons of the faults on the right](packages/inspect/screen.webp)

The screen shows the `relay start` of this folder: the people in each room, the doc and the conversations, every WebSocket frame, every call to your server, the logs, the metrics and the SQLite of each room. It works offline, and it is also at `http://127.0.0.1:8790/_inspect`.

The buttons provoke the faults of the cloud on your computer: a room that hibernates, a network that drops, an API that is down, a deploy. The same faults work from a terminal or a test:

```sh
npx @netunolabs/relay chaos hibernate my-room
```

`npx @netunolabs/relay inspect --prod` reads the live relay, with no buttons.

## Add your server

`devTicket` gives a ticket to whoever asks, and only works on your computer. Live, your server decides who enters:

```sh
npm install @netunolabs/relay-server
```

```js
// server.mjs
import { createServer } from "node:http"
import { createTicketHandler, Relay } from "@netunolabs/relay-server"
import { toNode } from "@netunolabs/relay-server/node"

const relay = new Relay({
  url: process.env.RELAY_URL,
  key: JSON.parse(process.env.RELAY_TICKET_KEY),
  secret: process.env.RELAY_INTERNAL_SECRET,
})

const tickets = createTicketHandler({
  relay,
  kicks: "everywhere",
  // Your session: who makes this request, or null
  authenticate: (request) => ({ person: "user:ana", name: "Ana" }),
  // Your permissions: "write", "read", or null
  levelOf: ({ person }, room) => "write",
})

const handler = (request) =>
  new URL(request.url).pathname === "/api/relay/ticket"
    ? tickets(request)
    : new Response("not found", { status: 404 })
createServer(toNode(handler)).listen(3000)
```

**Change `authenticate` and `levelOf` before you deploy.** As they are, anyone enters any room as Ana.

On the page, `ticketFrom` takes the place of `devTicket`, with the person who is signed in:

<!-- check page -->
```tsx
import { ticketFrom } from "@netunolabs/relay-client"

const ticket = ticketFrom("/api/relay/ticket", "user:ana")
```

The page asks its own origin, and Vite can pass `/api` on to your server:

```ts
// vite.config.ts
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://127.0.0.1:3000" } },
})
```

`start` gives the keys to your server through its environment. Run Vite in another terminal:

```sh
npx @netunolabs/relay start --exec "node server.mjs"
npx vite
```

The server also acts in the rooms, with the words of the page:

<!-- check server -->
```js
await relay.room("my-room").broadcast({ type: "changed" })
await relay.kick({ who: ["user:ana"], at: Date.now() })
```

The [server package](packages/server/README.md) has the rest: your own agents, your own database, and each error.

## Deploy to your Cloudflare account

Write a `netuno-relay.json`, with a name and the origin of your app:

```json
{ "name": "acme-relay", "origins": ["https://app.acme.com"] }
```

Sign in to Cloudflare, create the keys, and deploy:

```sh
npx wrangler login
npx @netunolabs/relay keys
npx @netunolabs/relay deploy
npx @netunolabs/relay keys show
```

`deploy` sends the code and the secrets in one version, walks through a test room, and prints the URL. The last line prints what goes in the environment of your server. The code is the same `server.mjs`.

**Keep a copy of `.relay/cloud.json` in a password manager.** The private keys exist only there, and the file stays out of git.

The example agent does not go along. Live, the agents answer at the `agentUrl` of the config, with `relay.handler({ turn })` from the server package.

[Deploy](docs/deploy.md) has each step, what usually stops it, and the two other ways: a [Terraform module](terraform/) for what is around the Worker, and a button that copies a [small project](templates/cloudflare/) to your GitHub and deploys from there:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/netunolabs/relay/tree/main/templates/cloudflare)

With the relay live, there is [a short guide for each task](docs/README.md#with-a-relay-that-is-live): update it, undo a deploy, swap a key, use your domain, change the mode, read an alert.

## Cost and limits

The relay is free. You pay Cloudflare, in your own account. These are its prices for [rooms](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [logs](https://developers.cloudflare.com/observability/pricing/), checked on 30 December 2026:

| | Workers Free | Workers Paid, from US$ 5 a month |
| --- | --- | --- |
| Requests to rooms: connections, calls and alarms. 20 incoming messages count as one | 100,000 a day | 1 million a month, then US$ 0.15 per million |
| Time a room is awake, at 128 MB | 13,000 GB-s a day | 400,000 GB-s a month, then US$ 12.50 per million |
| Rows written | 100,000 a day | 50 million a month, then US$ 1.00 per million |
| Data kept | 5 GB | 5 GB a month, then US$ 0.20 per GB |
| Requests to the Worker: each connection, and each call from your server, before it gets to the room | 100,000 a day | 10 million a month, then US$ 0.30 per million |
| Logs, which Cloudflare keeps for 7 days | 0.5 GB a day | 50 GB a month, then US$ 0.25 per GB. Keeping them: 10 GB a month, then US$ 0.10 per GB |

- **On Free,** past one of the limits of a day, the calls to the rooms fail until 00:00 UTC.
- **On Paid,** nothing stops by itself: [set a spending limit](docs/spend-limit.md).
- **A quiet room sleeps with its connections open.** Cloudflare does not bill the time it sleeps, nor the time of the pings. While someone is in it, the room wakes once a minute to check the connections.

The limits that an app meets first: a doc holds 3 MB, a message 50,000 characters, what a tab shares 4,000, and one person can have 20 connections in a room. [Limits and errors](docs/limits-and-errors.md) has all of them, and says which ones you can change.

## Packages

| Package | What it is |
| --- | --- |
| [`@netunolabs/relay`](packages/cli/README.md) | The `relay` command, with the compiled Worker in it |
| [`@netunolabs/relay-client`](packages/client/README.md) | The browser: the connection, the React hooks and the Tiptap extension |
| [`@netunolabs/relay-server`](packages/server/README.md) | Your server: tickets, calls to the rooms, agents and your database |

The [docs](docs/README.md) have the concepts, each limit and error, and the guides.

## Not related to Meta's Relay

This project has nothing to do with [Relay](https://relay.dev), Meta's GraphQL client for React.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to run the relay from the source and how to propose a change. For a security problem, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## License

[MIT](LICENSE). The code of others that goes inside the packages is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
