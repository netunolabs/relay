# Concepts

A room is a name that people connect to. It exists from its first use, and holds up to four things: who is here, events, one doc, and conversations. This script does three of them from a server:

```js
// say.mjs
import { Relay } from "@netunolabs/relay-server"

const relay = new Relay({
  url: process.env.RELAY_URL,
  key: JSON.parse(process.env.RELAY_TICKET_KEY),
  secret: process.env.RELAY_INTERNAL_SECRET,
})

const room = relay.room("wiki:42")
const permit = { actor: "agent:writer", by: "user:ana", iat: Date.now() }
await room.showAgent({ ...permit, name: "Writer", presence: { status: "reading" } })
await room.broadcast({ type: "tree-changed" })
await room.conversation("general").post({ ...permit, text: "Done" })
console.log(await room.getPeople())
```

```sh
npm install @netunolabs/relay-server
npm install -D @netunolabs/relay
npx @netunolabs/relay start --exec "node say.mjs"
```

## Three verbs

The page and the server use the same words. Pick by how long the thing stays true:

| Verb | Use it for | Kept? | On the page | On the server |
| --- | --- | --- | --- | --- |
| `share` | What is true while you are here: a cursor, a selected row | Until you leave | `room.share`, read with `usePresence` | `room.showAgent`, for an agent |
| `broadcast` | What just happened: a reaction, "the list changed" | No. Whoever is not in the room never hears of it | `room.broadcast`, read with `useRoomEvent` | `room.broadcast` |
| `post` | What should stay: a message | Yes | `useConversation(name).post` | `room.conversation(name).post` |

The doc has no verb: an editor writes in it.

## Room

The name is yours: up to 128 letters, numbers and `_ . : -`, like `wiki:acme:42`. It starts with a letter or a number.

- **Put people with the same access in the same room.** The relay checks access when someone enters, not on each message. If two groups see different things, give them two rooms.
- **What comes before the first `:` is the kind of the room.** Only the kind `test` is taken: `npx @netunolabs/relay deploy` walks through a room `test:…` to check itself.

## Person, agent and connection

- **A person** is `user:<id>`, with an id from your app. **An agent** is `agent:<id>`, and always acts for a person: `by` says who. Your app can also speak for itself in a conversation, as `system:<id>`.
- **A connection** is one tab in one room. Two tabs of Ana are one person with two connections, and `usePeople` gives you one entry for her.
- An agent needs no connection. Your server shows it with `showAgent`, for 30 seconds by default, and it leaves on its own when that time ends.

## Ticket

The relay does not know your sessions. When a tab wants to enter, it asks your server for a ticket: a short signed text that says who the person is, which room, and if they can write (`write`) or only read (`read`).

- A ticket opens one connection, once, and lasts 60 seconds.
- A tab that comes back asks for another one. It also asks about once an hour, so a change of access is seen without anyone doing anything.
- When someone loses access, **kick** them: the relay closes what they have open and refuses the tickets signed before that. Their next ticket is up to your server.

On your computer, `devTicket` gives a ticket to whoever asks. It works only with `relay start`. [Your server](your-server.md#1-the-ticket-route) has the real one.

## Presence

What each connection shares: any JSON object of up to 4,000 characters. The relay passes it on without reading it. It lives as long as the connection, and nobody can ask for it later.

## Doc

One [Yjs](https://docs.yjs.dev) document per room, with one or more named fields (`title`, `body`). Each field is one editor. Everyone's edits merge, also those made offline, and each edit keeps its author.

**The editor version** protects the doc from an old tab. When your editor learns a new kind of block, raise the number: tabs with a lower one can read, and cannot write.

## Conversation

A list of messages with a name, like `general`. A room can have many. A message can call up to 3 agents, and the relay asks your server for each answer, shows it to everyone while it arrives, and keeps the final message.

- An answer in progress is `answering`. An agent that is busy leaves the next message in a queue, `waiting`.
- The relay runs no model. It sends your server a request called a **turn**, and reads the answer line by line.

## Mode

The mode of a relay says who keeps its rooms when they leave memory:

- **`none`**: nobody. Only presence and events work.
- **`embedded`**, the default: the relay, in a second Durable Object next to each room. Everything works, with no database.
- **`api`**: your database, through your server. Everything works.

[The first page](../README.md#who-keeps-the-rooms) says when to choose each one. You can [change the mode](change-mode.md) later, and what is already written does not move on its own.

## What is stored where

The relay is a Worker on your Cloudflare account. Each room is one Durable Object, with its own SQLite database.

| What | Where | For how long |
| --- | --- | --- |
| Presence | With the connection | Until it closes |
| A shown agent | The room | Until its time ends: 30 seconds by default, 1 hour at most |
| Events | Nowhere | |
| A message | The room saves it before it passes it on. Then it goes to who keeps the rooms | The room's copy: at least 2 days after the last use |
| The doc | The room passes on each character at once, and saves every 2 seconds. Then it goes to who keeps the rooms | The room's copy: 7 days after the last person leaves the room |
| Spent tickets and kicks | The room | About 2 minutes: longer than any ticket lives |
| Which rooms a person entered | One small Durable Object per person, so a kick can find them. Off by default in `api` mode | While they can still be in the room |
| Offline edits and unsent messages | The person's browser, under names that start with `realtime1` | Until they are sent. A message, for 7 days |

In `embedded` mode, what is kept stays until you delete it, or for `archiveDays` after the last write. In `api` mode, that is up to your database.

**The relay delivers at least once, and in order.** If your database is down, nothing is lost: the room keeps what it has and tries again until it gets through.

## When a room sleeps

1. **It hibernates.** After about 10 seconds with nothing to do, Cloudflare unloads the room from memory and keeps the connections open. Nobody notices, and that time is not billed as duration. Presence survives, because it is stored with each connection, and Cloudflare answers the pings without waking the room. While someone is connected, it wakes once a minute to look for lost connections.
2. **It wakes** on the next message, call or alarm, and reads what it needs from its own SQLite.
3. **It goes cold.** With nobody connected and everything delivered, the room waits for the longest time in the table above, and deletes its own copy: 7 days with a doc, 2 days with only conversations.
4. **It comes back** the next time someone opens it, from who keeps the rooms: the relay's archive, or your server.

**If a room crashes** in the 2 seconds before a save, the tabs that typed those characters send them again. Only characters from a tab that never comes back are lost.

The 10 seconds are Cloudflare's, from [the life of a Durable Object](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/), checked on 30 December 2026. To see each of these happen, run `npx @netunolabs/relay chaos hibernate my-room`, or `cool`, or `crash`, next to `relay start`.
