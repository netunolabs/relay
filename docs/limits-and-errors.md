# Limits and errors

Each room of Netuno Relay is one object with [128 MB of memory](https://developers.cloudflare.com/workers/platform/limits/). The limits here keep one tab, one doc or one loop from taking the room down for everyone. A person who types does not meet them. A script does.

On a page, one hook tells you about most of them:

<!-- check page -->
```tsx
useRoomIssue((issue) => console.warn(issue.source, issue.code))
```

The others show where they happen:

| What | Where it shows |
| --- | --- |
| A message that is too long | In `outgoing` of `useConversation`, as `refused`, with the code `too_big` |
| A message with too many parts, or too many agents | `post` returns `null` |
| An answer that did not finish | The `reason` of the message |
| A doc that is full, or a room that wrote the most it can in a day | `blocked` of `useDoc`, while it lasts |
| Too many messages or bytes | `useRoomStatus`, as `offline` with the code `limited` |

- [Limits](#limits), and [the ones you can change](#limits-you-can-change)
- [Close codes](#close-codes), when a connection ends
- [Statuses](#statuses), when your server calls the relay
- [Why an answer did not finish](#why-an-answer-did-not-finish)

What the hooks return is in [the README of the client](../packages/client/README.md#the-connection).

"Characters" of an object are the characters of its JSON.

## Limits

### Names

| What | Limit |
| --- | --- |
| A room | 128 characters: letters, numbers and `_ . : -`. It starts with a letter or a number |
| A conversation, or a field of the doc | 64 characters, the same ones |
| The id of a message, a session or an edit | 64 characters: letters, numbers, `_` and `-` |
| The name of a person or an agent | 200 characters |

### Presence and events

| What | Limit | Past it |
| --- | --- | --- |
| What a connection shares | 4,000 characters | `useRoomIssue` gets `presence`, `too_big` |
| An event | 8,000 characters, and up to 100 names in `to` | `event`, `too_big` or `malformed`. From your server, `bad_request` |
| Shown agents | 50 in a room, 20 for one person. From 1 second to 1 hour each, 30 seconds by default | `limited` |

### Conversations

| What | Limit | Past it |
| --- | --- | --- |
| The characters of a message | 50,000 | `refused` in `outgoing`, with the code `too_big`. From your server, `too_big` |
| The parts of a message | 1,000 | `post` returns `null`. From your server, `bad_request` |
| Agents that one message calls | 3 in `to`, plus up to 3 from `setAgents` | `post` returns `null`. From your server, `bad_request` |
| Calls that wait for a busy agent, in one conversation | 50 | `busy` |
| Answers at the same time | 10 in a room, 3 for one person | The next one waits |
| An answer | 500,000 characters | It ends, with the reason `too_big` |
| One line that your server sends | 1,000,000 characters | The answer ends, with the reason `too_big` |
| Conversations open in one connection | 16 | `limited`. The page tries again |
| Conversations in use in one room | 500 | `limited` |
| Messages when a conversation opens | 50. `getMessages` gives up to 200 at a time | |
| A message that waits in the browser with no network | 7 days | `expired` |

### The doc

| What | Limit | Past it |
| --- | --- | --- |
| The doc | 3,000,000 bytes, with its history, and 150,000 pieces | `full`: only what makes it smaller gets in |
| Fields with text | 100, and 1,000 names ever used | `limited` |
| One edit | 1,500,000 bytes from a tab, 3,000,000 from your server | `too_big` |
| What a tab brings when it comes back | 3,000,000 bytes | `too_big` |
| One editor block inside another | 100 levels | `shape` |
| New tabs in which one person writes, in a day | 1,000 | `clients` |

A **piece** is a run of characters that one person wrote without stopping, or an editor block. Yjs keeps a mark for what was deleted, so a doc that was edited a lot is larger than its text.

### Calls from your server

| What | Limit | Past it |
| --- | --- | --- |
| The body, to the relay | 5,000,000 bytes | `too_big` |
| The body, to your server | 12,000,000 bytes for `snapshot`, 4,000,000 for `turn` | |
| The age of a signature | 60 seconds | `unauthenticated` |
| The age of `iat`, when someone writes | 120 seconds | `expired` |
| The life of a ticket | 120 seconds. The package gives 60 | `bad_ticket` |
| A kick | 100 names and 1,000 rooms per call. The package splits a longer list | `bad_request` |
| Rooms that a kick finds on its own | 200 per call | `incomplete`, with the rest in `failed`. The package goes on with them |
| How long the relay waits for your server | 15 seconds, for `state`, `sync` and `snapshot` | It tries again |

### Pace

Each person has a bucket in each room, for all their tabs together. It fills at a steady rate, and a burst can empty it.

| What | Rate | Burst | Past it |
| --- | --- | --- | --- |
| Messages | 60 per second | 300 | A cursor is skipped. Anything else closes the connection with 4429 |
| Bytes | 100,000 per second. A message counts for at least 256 | 8,000,000 | 4429 |

A tab that ignores the close and sends 1,000 messages more within a minute puts the person out for 10 minutes.

## Limits you can change

In `limits`, in `netuno-relay.json`. Times are in milliseconds:

```json
{
  "name": "acme-relay",
  "origins": ["https://app.acme.com"],
  "limits": { "maxDayBytes": 200000000, "turnMaxMs": 600000 }
}
```

| Name | Default | What it is |
| --- | --- | --- |
| `maxConnections` | 20 | Connections of one person in one room |
| `messagesPerS` | 60 | Messages per second, for one person in one room |
| `bytesPerS` | 100,000 | Bytes per second, for one person in one room |
| `maxDayBytes` | 50,000,000 | What a whole room writes in a day. Past it, nothing new gets in until 00:00 UTC (`day`) |
| `maxAgeMs` | 3,600,000 | How long a connection lives before it asks for another ticket, give or take a sixth. With more, the 75 minutes of a [key swap](rotate-key.md) are not enough |
| `turnQuietMs` | 60,000 | How long an agent can be silent before its answer ends |
| `turnMaxMs` | 3,600,000 | How long an answer can take in all |
| `docSyncMs` | 2,000 | How often the room saves and delivers the doc |
| `conversationSyncMs` | 500 | How often it delivers a conversation |
| `frameMs` | 50 | How long presence, and the words of an answer, wait to go out together |
| `sweepMs` | 60,000 | How often the room looks for lost connections and for work left |
| `staleMs` | 150,000 | Silence after which a connection counts as lost |
| `maxOwedBytes` | 8,000,000 | Bytes sent to a person and not read yet, before the room stops sending |
| `readMs` | 5,000 | How long that person has to read before they count as late |
| `maxWaitMs` | 60,000 | How long someone late waits for something big before a refusal |

`docSyncMs` is a trade. With a higher number the room writes fewer rows, one per author each time, and has more to ask back from the tabs if it crashes. Above 5,000, only the delivery waits longer: the browser asks for a save after 5 seconds.

## Close codes

The relay closes a WebSocket with one of these. The client already does what the last column says.

| Code | Name | Why | What the tab does |
| --- | --- | --- | --- |
| 4400 | `bad_message` | A frame that the relay does not understand | Stops |
| 4401 | `bad_ticket` | The ticket is expired, spent or not valid, or the connection reached its age | Asks for another. After 3 in a row, it waits 5 minutes |
| 4403 | `kicked` | A kick, or the room was deleted | Asks for another ticket within 2 seconds. Your server says if they are still in |
| 4405 | `forbidden` | The origin is not in `origins`, or a read-only person tried to write | Stops |
| 4408 | `stale` | The connection went silent | Comes back |
| 4413 | `too_big` | A text frame above 64,000 characters, or a presence above its limit | Stops |
| 4426 | `outdated` | The page speaks a version that this relay does not serve | Stops, and tries once more when the person returns to the tab |
| 4429 | `limited` | Too many connections, attempts, messages or bytes, or a tab that does not read | Waits 5 seconds or more, and comes back |
| 4500 | `misconfigured` | A variable of the relay is missing or wrong. The reason is its name | Comes back |
| 4503 | `unavailable` | The room did not answer | Comes back |

A tab that comes back waits a little longer each time. The reason of the close, a few words in English, is for your logs.

If a connection never opens and there is no code, look at the URL. A relay in the cloud answers 403 to `ws://`, and it has to be `wss://`.

## Statuses

What the relay answers to a call from your server, as `{"code":"…"}`. Your server answers the relay with the same ones. In `@netunolabs/relay-server`, they are the `status` and the `code` of a [`RelayError`](../packages/server/README.md#errors).

| Status | Code | Why, and what to do |
| --- | --- | --- |
| 400 | `bad_request` | The body does not say what this action needs |
| 400 | `malformed` | The bytes of an edit are not a Yjs update |
| 401 | `unauthenticated` | The signature is wrong, or older than 60 seconds: check the secret and the clock |
| 403 | `expired` | The permission was read too long ago: read it again |
| 403 | `revoked` | A kick came after the permission was read: read it again |
| 404 | `not_found` | No such action, a room name that is not valid, or something that was deleted |
| 405 | `bad_method` | Use `POST` |
| 409 | `conflict` | The id belongs to something else |
| 409 | `disabled` | This mode does not have it, or it is off in `netuno-relay.json` |
| 409 | `gap` | Something that comes before this is missing: read the doc again. `editDoc` does it, up to 3 times |
| 409 | `outdated` | A newer editor already wrote in the doc: raise your `editorVersion` |
| 413 | `too_big` | The body, or the message, is over its limit |
| 413 | `full` | The doc is full: make it smaller |
| 413 | `day` | The room wrote the most it can in a day: wait until 00:00 UTC |
| 413 | `shape` | The edit has something that a doc does not hold |
| 426 | `unsupported` | Another version of the protocol: update both sides |
| 429 | `busy` | Too many calls wait for the agents: try later |
| 429 | `clients` | This person wrote from too many new Yjs clientIDs in a day: join the edits in fewer calls |
| 429 | `limited` | Too many at once: try later |
| 500 | `misconfigured` | A variable of the relay is missing or wrong. `name` says which |
| 502 | `incomplete` | A kick did not reach every room. `failed` lists them: call it again with them |
| 503 | `unavailable` | The room did not answer, or your own server did not answer the room |

## Why an answer did not finish

An answer from an agent ends with a `status`: `done`, `stopped` by a person, `interrupted` or `failed`. The last two have a `reason`:

| `reason` | What happened |
| --- | --- |
| `quiet` | Your server was silent for `turnQuietMs` |
| `too_long` | It took more than `turnMaxMs` |
| `too_big` | It passed 500,000 characters |
| `cut` | The connection to your server dropped, with no `mark` to go on from |
| `restart` | The room restarted, with no `mark` to go on from |
| `revoked` | The person it answered was kicked |
| `unreachable` | Your server did not answer |
| `http_<status>` | It answered with this status, and no code. A status of 300 to 399 is a redirect, and the relay does not follow it |
| `agent_failed` | The turn threw, in `@netunolabs/relay-server` |
| `disabled` | This relay has no agent: put `agentUrl` in `netuno-relay.json` and deploy |
| Any other | The `code` that your server sent |

## Limits of Cloudflare

A relay on the Free plan stops for the day, until 00:00 UTC, when the account reaches one of these: 100,000 requests to Workers, 100,000 requests to Durable Objects, 13,000 GB-s of awake rooms (about 28 hours at 128 MB, all the rooms together), 100,000 rows written or 5 million rows read. All the rooms together can keep 5 GB. The numbers are from Cloudflare's [Workers](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) pages, checked on 30 December 2026. On a paid plan, you choose [the limit](spend-limit.md).
