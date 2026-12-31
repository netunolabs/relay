# Your server

Your server does one thing for every relay: it gives out tickets. With the [`server.mjs` of the first page](../README.md#add-your-server) running, this is a whole ticket:

```sh
curl http://127.0.0.1:3000/api/relay/ticket --data '{ "room": "wiki:42", "person": "user:ana" }'
```

```json
{
  "ticket": "eyJhbGciOiJFZDI1NTE5Ii…",
  "url": "ws://127.0.0.1:8790",
  "room": "wiki:42",
  "level": "write",
  "expiresAt": 1800000060000
}
```

If you have agents, your server also answers for them. If your database keeps the rooms, it saves them. This page is the contract, for any language. In TypeScript, [`@netunolabs/relay-server`](../packages/server/README.md) does all of it, and its README has [a server with an agent](../packages/server/README.md) and [one that keeps the rooms](../packages/server/README.md#keep-the-rooms-in-your-database).

## Who calls whom

| From | To | What for | Proof |
| --- | --- | --- | --- |
| Your page | Your server | [A ticket](#1-the-ticket-route) | Your session |
| Your page | The relay | A WebSocket at `<relay>/rooms/<room>` | The ticket |
| The relay | Your server | [An agent's answer, and the rooms](#3-what-the-relay-asks-you-for) in `api` mode | A signature with `RELAY_CALLBACK_SECRET` |
| Your server | The relay | [To write in a room, or kick someone](#4-what-you-can-ask-the-relay) | A signature with `RELAY_INTERNAL_SECRET` |

`npx @netunolabs/relay start` hands your server the four variables. For a live relay, `npx @netunolabs/relay keys show` prints them. A live relay that asks your server for nothing, in `embedded` mode with no `agentUrl`, has no `RELAY_CALLBACK_SECRET`.

## 1. The ticket route

The page sends `POST` with the room and the person it thinks is signed in:

```json
{ "room": "wiki:42", "person": "user:ana" }
```

Do these steps in this order. Each one closes a gap that the next would open:

1. Read the session. Nobody: `unauthenticated`. Someone other than `person`: `conflict`.
2. Save that this person can be in this room. This is the list you kick them from later.
3. Take the time, from the database that keeps your permissions. It becomes the `iat` of the ticket. The package wants a whole number of milliseconds.
4. Read the session again, and then the permission: `write`, `read` or none (`not_found`).
5. Sign, and answer 200 with what the top of this page shows: the ticket, the URL of the relay, and the `room`, the `level` and the end that are in the ticket. `expiresAt` is in milliseconds.

**The time comes before the permission.** A kick refuses every ticket signed before it. If you read the permission first and the clock after, someone who lost access between the two enters with a ticket that looks new.

A refusal is `{"code":"…"}`. The page gives up on `unauthenticated` (401), `conflict` (409) and `not_found` (404), and tries again on anything else. To slow down someone who asks too often, answer 429 with `Retry-After`, in seconds.

### The ticket

A JWT signed with Ed25519, by the key in `RELAY_TICKET_KEY`. The header, then the claims:

```json
{ "alg": "Ed25519", "typ": "realtime-ticket+jwt", "kid": "<the kid of the key>" }
```

| Claim | What goes in it |
| --- | --- |
| `jti` | An id for this ticket: up to 64 letters, numbers, `_` and `-`. It is spent on the first use |
| `sub` | `user:<id>` or `agent:<id>` |
| `by` | Only for an agent, and required: the person it acts for |
| `name` | The name others see. Up to 200 characters |
| `sid` | Optional, only for a person: the id of the session, so you can kick one session. Never the session token |
| `room` | The room |
| `level` | `read` or `write` |
| `editor` | Optional: the highest editor version that exists. Without it, a browser that lies about its version can lock the doc for the others |
| `aud` | The origin of the relay, like `https://relay.acme.com` |
| `iat` and `exp` | In seconds, and a fraction is fine. At most 120 seconds apart. The package uses 60 |

`alg` is `Ed25519`, the name from [RFC 9864](https://www.rfc-editor.org/rfc/rfc9864). A library that writes "EdDSA" makes tickets that the relay refuses.

The page connects with two WebSocket subprotocols, `realtime.v1` and the ticket itself. `@netunolabs/relay-client` does that.

## 2. Signed calls

Calls between your server and the relay are signed the same way in both directions. Join these six with a line break (`\n`), with none at the end:

```
realtime.v1
1800000000000
example-1
POST
/internal/rooms/my-room/event
21V2Tg-bFg8knRO6jQ7dliaw_-KSeAX0RAykjt6poeI
```

1. The version of the protocol.
2. The time, in milliseconds since 1970.
3. An id for this call: up to 64 letters, numbers, `_` and `-`.
4. The method.
5. The path and the query, exactly as in the URL.
6. The SHA-256 of the raw body, in base64url without `=`. A `GET` has an empty body, and its hash is `47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU`.

The signature is the HMAC-SHA-256 of that text, in base64url without `=`. The key is the secret as it is written, in UTF-8: do not decode it. If there are two, with a comma between them, the first one signs. Each part travels in a header:

| Header | Value |
| --- | --- |
| `x-realtime-protocol` | `realtime.v1` |
| `x-realtime-time` | Line 2 |
| `x-realtime-id` | Line 3 |
| `x-realtime-digest` | Line 6 |
| `x-realtime-signature` | The signature |

**To check yours**, the text above is a real call. With the body `{"event":{"type":"changed"}}` and the secret `0123456789abcdef0123456789abcdef`, the signature is:

```
fvWDTRkkiLc4A74ShPYBpEWApP3uBr4uoQgveX3pRUY
```

### Sign a call

```ts
// call.ts
import { createHash, createHmac, randomUUID } from "node:crypto"

export function signedHeaders(
  secret: string,
  method: string,
  url: string,
  body = "",
  time = String(Date.now()),
  id: string = randomUUID(),
): Record<string, string> {
  const { pathname, search } = new URL(url)
  const digest = createHash("sha256").update(body).digest("base64url")
  const text = ["realtime.v1", time, id, method, pathname + search, digest]
  const signature = createHmac("sha256", secret)
    .update(text.join("\n"))
    .digest("base64url")
  return {
    "content-type": "application/json",
    "x-realtime-protocol": "realtime.v1",
    "x-realtime-time": time,
    "x-realtime-id": id,
    "x-realtime-digest": digest,
    "x-realtime-signature": signature,
  }
}

const secret = process.env.RELAY_INTERNAL_SECRET ?? ""
const url = `${process.env.RELAY_URL}/internal/rooms/my-room/event`
const body = JSON.stringify({ event: { type: "changed" } })
const headers = signedHeaders(secret, "POST", url, body)
const res = await fetch(url, { method: "POST", headers, body })
console.log(res.status, await res.text()) // 200 {"ok":true}
```

```sh
npx @netunolabs/relay start --exec "node call.ts"
```

Node runs a `.ts` file without a build from 22.18 on.

### Check a call

This server answers for an agent with no package at all. In the default mode, this is all that the relay asks of you:

```ts
// agent.ts
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage } from "node:http"

// Two of them during a key swap, separated by a comma. Either one is good.
const secrets = (process.env.RELAY_CALLBACK_SECRET ?? "").split(",")
if (!secrets[0]) throw new Error("RELAY_CALLBACK_SECRET is missing")

function isSigned({ headers, method, url }: IncomingMessage, body: Buffer) {
  const header = (name: string) => String(headers[`x-realtime-${name}`] ?? "")
  const time = header("time")
  if (!/^\d+$/.test(time) || Math.abs(Date.now() - Number(time)) > 60_000)
    return false
  const digest = createHash("sha256").update(body).digest("base64url")
  const text = ["realtime.v1", time, header("id"), method, url, digest]
  const given = Buffer.from(header("signature"), "base64url")
  return secrets.some((secret) => {
    const mine = createHmac("sha256", secret).update(text.join("\n")).digest()
    return given.length === mine.length && timingSafeEqual(given, mine)
  })
}

createServer(async (request, response) => {
  const refuse = (status: number, code: string) => {
    response.writeHead(status, { "content-type": "application/json" })
    response.end(JSON.stringify({ code }))
  }
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const version = request.headers["x-realtime-protocol"]
  if (version && version !== "realtime.v1") return refuse(426, "unsupported")
  if (!isSigned(request, body)) return refuse(401, "unauthenticated")
  if (request.method !== "POST" || !request.url?.endsWith("/turn"))
    return refuse(404, "not_found")
  const { by, messages } = JSON.parse(body.toString())
  response.writeHead(200, { "content-type": "application/x-ndjson" })
  const say = (line: object) => response.write(`${JSON.stringify(line)}\n`)
  say({ type: "ping" }) // "I am here", before the model says anything
  say({ type: "text", delta: `Hello, ${by}. ` })
  say({ type: "text", delta: `I read ${messages.length} messages.` })
  say({ type: "finish" })
  response.end()
}).listen(3000)
```

```sh
npx @netunolabs/relay start --agent http://127.0.0.1:3000/relay --exec "node agent.ts"
```

Add a limit to the size of the body before you put it live. The relay sends up to 4,000,000 bytes to `turn`, and up to 12,000,000 to `snapshot`.

- **Refuse with a code.** Another version of the protocol is 426 `unsupported`, a bad signature is 401 `unauthenticated`, a body that is too large is 413 `too_big`.
- **Hash the bytes as they arrive.** A body that was parsed and written again has another hash.
- **Use the path of the URL that the relay called.** A proxy in front of you that rewrites it breaks the signature.
- A call is good for 60 seconds, so your clock has to be right. Inside that time the same call can arrive twice: see [Retries](#5-retries).

In TypeScript, `readCall` and `signedHeaders` from `@netunolabs/relay-server/protocol` do both sides.

## 3. What the relay asks you for

| Request | In which mode | What for |
| --- | --- | --- |
| `POST <url>/turn` | `embedded` with `agentUrl`, and `api` | An agent has to answer |
| `GET <url>/rooms/<room>/state?block=<block>` | `api` | A cold block is coming back |
| `POST <url>/sync` | `api` | There are new entries to save |
| `POST <url>/snapshot` | `api` | The whole doc, up to one entry |

`<url>` is `agentUrl` or `callbackUrl` in `netuno-relay.json`: `--agent` and `--api` on your computer. In `embedded` mode, your server only ever hears `turn`.

**The relay does not follow redirects.** One would take what people wrote, and the signature, to another URL. Put the final URL there: with `https`, and with the `www` if your server adds it. If your framework redirects a path to add a slash at the end, turn that off for these routes.

A **block** is one of the two things a room keeps: `doc`, or `conversation:<name>`. Each block is a list of entries, numbered 1, 2, 3 and so on.

### `turn`: an agent answers

```json
{
  "room": "my-room",
  "conversation": "general",
  "turn": "turn.0ac4b1d2-7c1e-4d0f-9a55-3f1f4c1f8a10",
  "agent": "agent:writer",
  "by": "user:ana",
  "replyTo": "0cd3a7e2-52b4-4a7e-8f43-6c4a1f0b9d11",
  "messages": [
    {
      "id": "0cd3a7e2-52b4-4a7e-8f43-6c4a1f0b9d11",
      "seq": 1,
      "actor": "user:ana",
      "by": null,
      "at": 1800000000000,
      "parts": [{ "type": "text", "text": "Hi!" }],
      "status": "done",
      "to": ["agent:writer"]
    }
  ]
}
```

- `turn` is the id of the answer. **The same id again is the same request:** the relay did not get your answer, or lost it halfway, and asks again. Do not start, or charge for, a second one.
- `replyTo` is the message to answer. When the agent was busy and several are waiting, `answers` lists them all.
- `messages` has the last messages of the conversation. In `api` mode, it has the ones your database may not have yet, so read the older ones from there.

Answer 200 with one JSON object per line, as the words come:

| Line | What it does |
| --- | --- |
| `{"type":"text","delta":"…"}` | Adds text to the answer |
| `{"type":"data","id":"…","name":"…","data":…}` | Adds a part that your page draws: a tool, a file. The same `id` replaces it |
| `{"type":"ping"}` | Nothing to say yet |
| `{"type":"mark","cursor":"…"}` | A point you can [go on from after a drop](#turn-again-go-on-after-a-drop) |
| `{"type":"finish"}` | The end. With `parts`, they replace everything said so far |
| `{"type":"error","code":"…"}` | The answer failed, and people see the code |

- **Send the first line at once**, a `ping` if you have nothing yet, and another before each 60 seconds of silence. Otherwise the relay ends the answer with the reason `quiet`. The package sends one every 15 seconds.
- **An answer that stops with no `finish`, no `error` and no `mark`** is left as it is, marked `interrupted`.
- To refuse, answer `{"code":"…"}` with a status from 400 to 499. On a 5xx, the relay sends the same `turn` twice more, after 1 and 3 seconds: if you saved the id, delete it before you answer.
- A `code`, here and in `error`, has up to 64 characters. The relay cuts the rest.
- **An answer with nothing in it leaves no message:** a `finish` after no `data` and no text, or only spaces.
- When someone stops the answer, the relay closes the connection. With no `mark`, that is the sign to stop your agent.

### `turn` again: go on after a drop

A long answer can outlive a connection: the network drops, or the relay restarts in a deploy. With a `mark` from time to time, people see the answer go on. The `cursor` is yours, and has from 1 to 512 characters. The relay ignores a `mark` with a longer one.

After a drop, the relay sends the same `turn` again, with the last cursor in `after` and only the last message in `messages`. Answer 200, with the lines that come after that mark. The relay forgets the ones that it had already heard after it.

Once you send a `mark`:

- **A connection that closes no longer means stop.** It looks the same when the network drops and when someone stops the answer, so keep the agent working.
- **The stop arrives as the message whose `id` is the `turn`.** So does any other end. In `api` mode, it comes in `sync`. In `embedded` mode nothing calls you: ask the relay for the [`state`](#4-what-you-can-ask-the-relay) of `conversation:<name>`, and stop the agent when the `turn` is no longer in `answering`.
- **`after` can come for a turn that your agent has already finished,** when the connection drops before the `finish` arrives. So keep the lines until that message arrives. If you no longer have them, answer with a status from 400 to 499: the answer ends as `interrupted`, with what people already saw.
- **Stop the agent, and forget its lines, when nobody has listened for 2 minutes.** The relay comes back 1 second after a drop, and tries for up to 60 seconds. If it restarted with nobody in the room, it can take another minute to begin. This limit also covers an answer with nothing in it, which leaves no message.

### `state`: what you have of a block

`block` is encoded, as in `?block=conversation%3Ageneral`. Answer 200. A block that nobody used yet is empty:

```json
{ "last": 0, "snapshot": null, "entries": [], "clients": [] }
```

| Field | What goes in it |
| --- | --- |
| `last` | The number of the last entry you have |
| `snapshot` | For the doc, the newest one: `{ "upto", "data", "editor" }`. Otherwise `null` |
| `entries` | The doc: every entry after the snapshot. A conversation: the last 50, or fewer if they pass 2,000,000 characters |
| `clients` | The doc: `[clientID, actor]` for every `binds` you ever received. The first actor to use a clientID owns it |
| `ids` | A conversation, optional: `[message id, seq, actor]` of the messages before `entries`, from the last 30 days and up to 10,000. With them, a message that a browser sends again does not enter twice |
| `agents` | A conversation, optional: the agents that every message calls |

**Answer 404 `{"code":"not_found"}` only for a block or a room that you deleted.** The relay deletes its copy. Any other status is "try later", and the person sees `unavailable`.

### `sync`: save these entries

```json
{
  "room": "page-7",
  "block": "conversation:general",
  "from": 1,
  "to": 1,
  "entries": [
    {
      "seq": 1,
      "kind": "message",
      "actor": "system:billing",
      "by": null,
      "at": 1798642397895,
      "binds": null,
      "data": "eyJpZCI6Im0xIiwicGFydHMiOlt7InR5cGUiOiJ0ZXh0IiwidGV4dCI6IlBhaWQifV0sInN0YXR1cyI6ImRvbmUifQ=="
    }
  ]
}
```

| `kind` | What `data` has, in base64 |
| --- | --- |
| `message` | JSON: `{ id, parts, status, … }`. Here, `{"id":"m1","parts":[{"type":"text","text":"Paid"}],"status":"done"}` |
| `update` | A Yjs update. `binds` lists the clientIDs that `actor` starts to use with it |
| `editor` | The editor version, as text: from here on, only this one or a newer one writes in the doc |

Always answer 200, with what happened:

| Answer | When |
| --- | --- |
| `{"outcome":"stored","last":1}` | Everything up to `to` is saved, now or before. Save the entries above your `last`, in one transaction with the new `last` |
| `{"outcome":"gap","last":0}` | `from` is more than your `last` + 1. The relay goes back and sends what you miss |
| `{"outcome":"diverged","last":1}` | You already have one of these numbers with another `at` or `actor`. The relay stops delivering this block and logs `outbox-stopped`, because one of the two has the wrong history |
| `{"outcome":"gone","at":1798642397895}` | You deleted this block at that time. With `"room":true`, the whole room |

**Save first, answer after.** Once you say `stored`, the relay is free to forget those entries. The key of an entry is the room, the block and `seq`.

### `snapshot`: the doc in one piece

The relay sends one about a minute after an edit, so a cold doc does not open from thousands of entries:

```json
{
  "room": "page-7",
  "upto": 3,
  "data": "<a Yjs update, in base64>",
  "editor": 1,
  "text": { "body": "Reviewed." },
  "version": false
}
```

- Keep the one with the highest `upto`, and answer `{"outcome":"stored"}`, also to one that arrives late or twice.
- If `upto` is above your `last`, answer 409 `{"code":"gap"}`. It comes back later.
- `text` is the plain text of each field, for your search.
- `version: true` means that the doc has been quiet for 10 minutes: a good one to keep for a history of versions.

### Check your server

`checkApi`, from `@netunolabs/relay-server/testing`, calls your routes as the relay does and says which rule fails. It needs Node, and your server can be in any language. [The README of the package](../packages/server/README.md#check-your-api) has the script to copy. It writes real rooms, named `check:…`, so point it at a test database. If your server accepts only rooms, conversations and people that it knows, or keeps no doc, say so in the options.

## 4. What you can ask the relay

`POST <relay>/internal/rooms/<room>/<action>`, signed with `RELAY_INTERNAL_SECRET`, with a JSON body:

| Action | Body | Answer |
| --- | --- | --- |
| `event` | `{ event, to? }`: an event for whoever is in the room, or only for the names in `to`, like `user:ana` | `{"ok":true}` |
| `presence` | `{ actor, by, name, iat, ttlMs, level?, presence?, typing? }`: shows an agent. `ttlMs: 0` hides it. `typing` is the name of a conversation, or `null`. In a second call, what is left out stays, the keys of `presence` add up, and a `null` takes one out | `{"ok":true}` |
| `people` | `{}` | `{ people }`: one per connection and per shown agent |
| `message` | `{ conversation, id, actor, by?, iat, parts, to? }` | `{"seq":1}` |
| `history` | `{ conversation, before?, max? }`: only in `embedded` mode | `{ messages }` |
| `agents` | `{ conversation, agents }`: the agents that every message calls | `{ agents }` |
| `state` | `{ block }` | The doc or the conversation, as it is now |
| `editor` | `{ editor }`: the lowest editor version that can write | `{"editor":1}` |
| `edit` | `{ op, actor, by?, name, iat, editor, update, presence? }`: a Yjs update, in base64 | `{"seq":3}` |
| `erase` | `{ block }`, or `{ at }` for the whole room | `{"closed":0}` |
| `resume` | `{ block? }`: deliver again, after an `outbox-stopped` | `{"ok":true}` |
| `info` | `{}`: a diagnosis of the room | Its blocks, and what each one has not delivered |

Two more have no room: `POST <relay>/internal/kick` ([below](#6-take-access-away)) and `POST <relay>/internal/keys`, which answers `{ keys, url }` with the ids of the ticket keys it accepts.

**`iat` is when you read the permission** of whoever writes, in whole milliseconds. If they were kicked after that, the answer is 403 `revoked`. If it is more than 120 seconds old, 403 `expired`.

An error is `{"code":"…"}`. All of them are in [Limits and errors](limits-and-errors.md#statuses).

## 5. Retries

Everything here can arrive twice. The rule is the same on both sides: **the same id is the same thing.**

| Call | Who repeats it | What makes it safe |
| --- | --- | --- |
| `sync` | The relay, until you answer. The pause goes from 1 or 2 seconds up to a minute | The number of the entry |
| `snapshot` | The relay | `upto` |
| `turn` | The relay, on a 5xx or an answer that never starts and, after a `mark`, on a drop | The id in `turn`, and the cursor in `after` |
| `message` | You | `id`. The second answer has `"repeated":true`. The same id from another actor is 409 `conflict` |
| `edit` | You | `op`, and the same bytes |
| `kick`, `erase` | You | The same `at` |
| `state`, `people`, `history`, `info`, `agents`, `editor`, `resume` | You | They read, or say the final value |
| `event` | Nobody | A second one shows twice |
| `presence` | Nobody. The next one makes up for a lost one | An old one that arrives late would undo a newer one |

The package repeats what is safe, up to three times within 20 seconds, on a network error or a 5xx. It throws `RelayError`, with the `code`. `event` and `presence` are never repeated, except to hide an agent. `kick` insists more, because someone who lost access must leave: up to 8 tries of 20 seconds for each group of rooms. In a function with a time limit, [give it a `signal`](../packages/server/README.md#kick).

To be able to repeat a message after your own process dies, give it an `id` from your database. Without one, the package makes a new id on each `post`.

## 6. Take access away

A ticket opens the door, and an open connection stays for about an hour. When someone loses access, close it now:

<!-- check server: at -->
```js
await relay.kick({ who: ["user:ana"], rooms: ["wiki:42"], at })
```

The body of `POST <relay>/internal/kick` is the same: `who` with up to 100 names, `rooms` with up to 1,000, and `at` in whole milliseconds.

1. Change the permission in your database, and take `at` from the clock of the same database, **after the change**.
2. In the same transaction, save the kick in a queue. If your process dies before the call, someone else makes it.
3. Call `kick`, and repeat it with the same `at` until it works. On an error, `failed` lists the rooms it missed.

- `who` can have `user:<id>`, `agent:<id>`, `session:<id>` or `*` for everyone. A kick of a person also takes the agents that act for them.
- Without `rooms`, the relay finds them itself. That works in the `none` and `embedded` modes, and in `api` mode with `"kickIndex": true` in `netuno-relay.json`. In the ticket handler, that is `kicks: "everywhere"`, with no `note`.
- **To delete a room or a block in `api` mode, delete it in your database first**, and then call `relay.room(id).delete({ at })`. In the other order, the relay could read it back.

## 7. The order of deploys

When a new version changes the contract, go in this order:

1. **Your server**, with the new `@netunolabs/relay-server`.
2. **The relay**: `npx @netunolabs/relay deploy`.
3. **Your page**, with the new `@netunolabs/relay-client`.

The same goes for a new route of yours: put `turn` live before the relay has an `agentUrl`, and the four routes before you [change to the `api` mode](change-mode.md). While your server is down, the open rooms go on and keep what you did not confirm. A cold one waits for it.

A page that is too old for the relay gets the close code 4426: its status says `outdated`, and the person has to reload it.

## 8. Keys

| Variable | Who has it | If it leaks |
| --- | --- | --- |
| `RELAY_TICKET_KEY` | Your server, the private half. The relay has only the public one | Someone can enter any room as anyone |
| `RELAY_INTERNAL_SECRET` | Both | Someone can write in any room as anyone |
| `RELAY_CALLBACK_SECRET` | Both | Someone can ask your server for what the relay asks: call your agents and, in `api` mode, read the rooms and write in them |

None of them ever goes to the page. To change one with nobody dropped, see [Swap a key](rotate-key.md): for a while the relay accepts the old one and the new one, and so does a server that reads the secret as a list, like `agent.ts` above.
