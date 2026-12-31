# @netunolabs/relay-client

Netuno Relay in the browser: who is here, a doc that people edit together, and conversations with agents, as React hooks and a Tiptap extension. Everything also works [without React](#without-react).

```sh
npm install @netunolabs/relay-client
```

React 19.2 or newer, Yjs and Tiptap are optional peers: install only what you use. For the doc, add Yjs and Tiptap 3:

```sh
npm install yjs y-protocols @tiptap/core @tiptap/pm @tiptap/react @tiptap/starter-kit @tiptap/y-tiptap
```

The doc also uses `lib0`, which comes with Yjs. Only Yarn with Plug'n'Play needs you to add it: `yarn add lib0`.

This page is a doc that every tab edits together:

```tsx
// src/App.tsx
import { devTicket } from "@netunolabs/relay-client"
import { RelayProvider, RelayRoom, usePeople } from "@netunolabs/relay-client/react"
import { useDocExtension } from "@netunolabs/relay-client/tiptap"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"

const ticket = devTicket("http://127.0.0.1:8790")

export function App() {
  return (
    <RelayProvider ticket={ticket}>
      <RelayRoom id="my-doc" editorVersion={1}>
        <Page />
      </RelayRoom>
    </RelayProvider>
  )
}

function Page() {
  const people = usePeople()
  const body = useDocExtension("body")
  const extensions = [StarterKit.configure({ undoRedo: false }), body]
  const editor = useEditor({ extensions })
  return (
    <main>
      <h1>Here now: {people.map(({ name }) => name).join(", ")}</h1>
      <EditorContent editor={editor} />
    </main>
  )
}

export default App
```

Add [the CSS of the cursors](#the-cursors-of-the-others) to the page too. Without it, the cursor of another person breaks the line where it is.

It needs a relay on your computer. This one runs in the folder of your app, with no account and no database:

```sh
npx @netunolabs/relay start
```

The [React example](https://github.com/netunolabs/relay/tree/main/examples/react) is a whole app to copy. The [first page of the project](https://github.com/netunolabs/relay) says what a room is and how to deploy.

## Find what you need

| You want | Use | Kept? |
| --- | --- | --- |
| [To open a room](#the-provider-and-the-room) | `RelayProvider`, `RelayRoom`, `useRoom`, `useRelayClient` | |
| [Who is here](#who-is-here) | `usePeople`, `useMe`, `PeopleStack`, `useAway`, `colorOf` | No |
| [Cursors, and anything else a tab shares](#what-each-tab-shares) | `usePresence`, `room.share` | No |
| [To tell everyone that something happened](#events) | `room.broadcast`, `useRoomEvent` | No |
| [To talk, and to call an agent](#conversations) | `useConversation`, `postIn` | Yes |
| [To write together](#the-doc) | `useDocExtension`, `useDocField`, `useDoc`, `useUnmergedText` | Yes |
| [Is my work safe?](#is-the-work-safe) | `useSaveStatus` | |
| [Did the connection drop?](#the-connection) | `useRoomStatus`, `client.retry` | |
| [Did something go wrong?](#what-went-wrong) | `useRoomIssue` | |
| [Who may enter](#tickets) | `devTicket`, `ticketFrom`, `ticketError` | |

| Import | What is in it | At most |
| --- | --- | --- |
| `@netunolabs/relay-client/react` | The provider, the room, `PeopleStack` and the hooks | 12.1 kB |
| `@netunolabs/relay-client/tiptap` | `useDocExtension` | 18.7 kB |
| `@netunolabs/relay-client/react/doc` | `useDoc`, `useDocField` and `useUnmergedText` | 14.1 kB |
| `@netunolabs/relay-client` | The client without React, the tickets, `postIn`, `conversationIn` and `colorOf` | 11.6 kB |
| `@netunolabs/relay-client/doc` | The doc without React | 13.5 kB |
| `@netunolabs/relay-client/socket` | Only the connection, for an app that reads the frames itself | 2.0 kB |

The sizes are minified and gzipped, without the peers. A test in the repository holds each one. The entries share code, so two of them do not add up. Only an app that imports the doc pays for Yjs.

`useMe`, `usePeople`, `useRoomStatus`, `useConversation` and `useDoc` take a selector, and then draw again only when what it returns changes: `usePeople((people) => people.length)`. The other hooks already read one part.

## Your app's types

Say once what each tab shares and which events your app sends. Every hook then knows them:

```ts
// src/room-types.ts
import type {} from "@netunolabs/relay-client"

declare module "@netunolabs/relay-client" {
  interface Register {
    presence: { cursor: { x: number; y: number } | null; isAway?: boolean }
    event: { type: "wave" } | { type: "changed" }
  }
}
```

Keep the first line, or any other import of this package. Without it, the declaration replaces the types of the package instead of adding to them.

The samples below use these types. Each one is a component to put inside a `RelayRoom`.

## The provider and the room

`RelayProvider` knows who is in this tab. `RelayRoom` opens a room, and everything inside it shares one connection.

<!-- check page -->
```tsx
import { ticketFrom } from "@netunolabs/relay-client"
import { RelayProvider, RelayRoom } from "@netunolabs/relay-client/react"
import type { ReactNode } from "react"

interface WikiPageProps {
  person: string
  page: string
  children: ReactNode
}

function WikiPage({ person, page, children }: WikiPageProps) {
  return (
    <RelayProvider ticket={ticketFrom("/api/relay/ticket", person)}>
      <RelayRoom
        id={`wiki:${page}`}
        initialPresence={{ cursor: null }}
        editorVersion={1}
        atoms={["image"]}
      >
        {children}
      </RelayRoom>
    </RelayProvider>
  )
}
```

| `RelayProvider` | |
| --- | --- |
| `ticket` | Where the [tickets](#tickets) come from. It may be a new function on every render: only another person closes the rooms and starts over |
| `person` | Who is signed in, like `user:ana`. `devTicket` and `ticketFrom` already say it |
| `graceMs` | How long a room stays open after the last component leaves it. Default: 3,000 |

| `RelayRoom` | |
| --- | --- |
| `id` | The name of the room: up to 128 letters, numbers, `_`, `.`, `:` or `-`, and the first one is a letter or a number |
| `initialPresence` | What this tab shares on entering, until it shares something else |
| `editorVersion` | The version of your editor's schema. Default: 0. [When to raise it](#what-your-app-needs-to-do) |
| `atoms` | The editor blocks worth keeping as unmerged text even when they are empty, like an image |

The last three count when the tab first opens the room. Two `RelayRoom` with the same `id` use the same connection, and a screen can have more than one room.

`useRoom()` returns the room, with the actions: `room.id`, `room.share` and `room.broadcast`. They are always the same functions. `useRelayClient()` returns the client, for `client.retry()` and `client.signOut()`:

<!-- check page -->
```tsx
import { useRelayClient } from "@netunolabs/relay-client/react"

function SignOut() {
  const client = useRelayClient()
  const leave = async () => {
    await client.signOut()
    location.assign("/sign-out")
  }
  return <button onClick={leave}>Sign out</button>
}
```

`signOut` closes every room and deletes what this person had in this browser, in every tab.

## Who is here

`usePeople()` returns everyone in the room, with one entry per person or agent. This person is there too:

```json
{
  "id": "user:ana",
  "name": "Ana",
  "isMe": true,
  "connections": [
    { "id": "c1", "level": "write", "presence": { "cursor": null }, "typing": null }
  ]
}
```

A person in two tabs is one entry with two connections. An agent says in `by` which person it acts for.

`useMe()` returns this tab: `{ id, name, by, level, presence }`. The room says the `name` and the `level`, so both are `null` until this tab enters, and while it has no connection.

<!-- check page -->
```tsx
import { colorOf } from "@netunolabs/relay-client"
import { PeopleStack, useMe, usePeople } from "@netunolabs/relay-client/react"

function Here() {
  const people = usePeople()
  const name = useMe((me) => me.name) ?? "Entering…"
  return (
    <header>
      <p>You are {name}</p>
      <PeopleStack
        people={people}
        label="In this room"
        max={4}
        renderPerson={({ id, name }) => (
          <span style={{ background: colorOf(id) }}>{name}</span>
        )}
        renderMore={(count) => `and ${count} more`}
      />
    </header>
  )
}
```

`PeopleStack` is a list with no style of its own. By default it shows the initials and `+3`. It also takes a `className`, and the item with the count has `data-relay="more"`.

`colorOf(person)` gives a person the same color on every screen. `colorOf(person, "#0a7d55")` uses the color the person chose.

`useAway(ms)` is true after a minute, or `ms`, with the tab hidden or unused. Share it if the others should see it:

<!-- check page -->
```tsx
import { useAway, useRoom } from "@netunolabs/relay-client/react"
import { useEffect } from "react"

function ShareAway() {
  const room = useRoom()
  const isAway = useAway()
  useEffect(() => {
    room.share({ isAway })
  }, [room, isAway])
  return null
}
```

## What each tab shares

`room.share(patch)` shares something about this tab: any small JSON. It joins what the tab already shared, key by key, and shows in `useMe` at once. Call it on every move: the client sends at most one frame every 80 ms, and the last value always goes. It returns `false`, and changes nothing, if everything the tab shares would pass 4,000 characters.

`usePresence(key)` returns what the other tabs share under a key, one item per connection: `{ id, person, value }`. A tab that shares nothing there, or `null`, is not in the list.

<!-- check page -->
```tsx
import { colorOf } from "@netunolabs/relay-client"
import { usePresence, useRoom } from "@netunolabs/relay-client/react"

function Cursors() {
  const room = useRoom()
  const cursors = usePresence("cursor")
  return (
    <div
      style={{ position: "relative", height: 300 }}
      onPointerMove={({ clientX, clientY, currentTarget }) => {
        const { left, top } = currentTarget.getBoundingClientRect()
        room.share({ cursor: { x: clientX - left, y: clientY - top } })
      }}
      onPointerLeave={() => room.share({ cursor: null })}
    >
      {cursors.map(({ id, person, value }) => (
        <span
          key={id}
          style={{
            ...{ position: "absolute", pointerEvents: "none" },
            ...{ left: value.x, top: value.y, color: colorOf(person.id) },
          }}
        >
          {person.name}
        </span>
      ))}
    </div>
  )
}
```

The item of a cursor that did not move is the same object as before, so a `memo` component draws again only the ones that moved.

## Events

`room.broadcast(event, { to })` tells the others that something happened: everyone else, or only the names in `to`, like `["user:ana"]`. It is not kept and does not wait for a connection. It returns `false` if it did not go: with no connection, for a read-only person, or over 8,000 characters.

`useRoomEvent(onEvent, { onEnter })` hears the events of the others and of your server. `from` is a person, as in `usePeople`. It is `null` when the event came from the server, with `isServer`, or from someone this tab does not see.

<!-- check page -->
```tsx
import { useRoom, useRoomEvent } from "@netunolabs/relay-client/react"
import { useState } from "react"

function Wave({ reload }: { reload: () => void }) {
  const room = useRoom()
  const [said, setSaid] = useState("")
  useRoomEvent(
    (event, { from, isServer }) => {
      if (event.type === "wave") setSaid(`${from?.name ?? "Someone"} waved`)
      if (event.type === "changed" && isServer) reload()
    },
    { onEnter: reload },
  )
  return (
    <p>
      <button onClick={() => room.broadcast({ type: "wave" })}>Wave</button>
      {said}
    </p>
  )
}
```

A lost event does not come back. `onEnter` runs each time this tab enters the room, the first time and after every drop: read your data again there.

## Conversations

`useConversation(name)` opens a conversation of the room while the component is on the screen. A room can have up to 500, and a tab can have 16 open.

<!-- check page -->
```tsx
import type { Part } from "@netunolabs/relay-client"
import { useConversation, useRoomStatus } from "@netunolabs/relay-client/react"

const textOf = (parts: readonly Part[]) =>
  parts.map((part) => (part.type === "text" ? part.text : "")).join("")

function Talk() {
  const { messages, answering, outgoing, post, stop, askAgain, retry } =
    useConversation("general")
  const canWrite = useRoomStatus(({ phase }) => phase !== "readonly")
  const ask = (form: FormData) => {
    post({ text: String(form.get("text")), to: ["agent:writer"] })
  }
  return (
    <section>
      {messages.map(({ id, actor, parts, status }) => (
        <p key={id}>
          {actor}: {textOf(parts)}
          {canWrite && status !== "done" && (
            <button onClick={() => askAgain(id)}>Ask again</button>
          )}
        </p>
      ))}
      {answering.map(({ id, agent, parts }) => (
        <p key={id} aria-busy>
          {agent}: {textOf(parts)}
          {canWrite && <button onClick={() => stop(id)}>Stop</button>}
        </p>
      ))}
      {outgoing.map(({ id, parts, state }) => (
        <p key={id}>
          {textOf(parts)} ({state})
          {canWrite && state !== "sending" && (
            <button onClick={() => retry(id)}>Try again</button>
          )}
        </p>
      ))}
      {canWrite && (
        <form action={ask}>
          <input name="text" aria-label="Message" required />
          <button>Send</button>
        </form>
      )}
    </section>
  )
}
```

| Field | What it is |
| --- | --- |
| `messages` | The ones the room saved, in order. The last 50 come when it opens |
| `answering` | What the agents are writing now |
| `waiting` | The messages in the queue of an agent, `{ id, agent, by }`. One that waits for two agents comes twice |
| `outgoing` | What this person sent and is not in `messages` yet, with a `state`: `sending`, `unsent` (only goes if the person asks) or `refused` (the `code` says why). `isKept` is `false` if it is only in this tab |
| `typing` | The other people who are typing here |
| `isLoading`, `error` | Whether it has not opened yet, and why. `not_found` (deleted) and `disabled` (the relay is in `none` mode) are final. The others try again |
| `hasOlder` | There are messages before the first one |

| Function | What it does |
| --- | --- |
| `post({ text, to })` | Sends a message, and calls up to 3 agents in `to`. Returns its id, or `null` if it is invalid. In place of `text` it takes `parts`, and an `id` of yours: the same id never enters twice |
| `retry(id)`, `discard(id)` | Tries again, or throws away, one of `outgoing` |
| `stop(id)` | Stops an answer, or takes a message out of the queue |
| `askAgain(id)` | Asks again for the last answer, if it did not end well |
| `setTyping(true)` | Call it on every key. The notice disappears after 4 s without typing |
| `addOlder(page)` | Joins an older page to `messages` |

The functions never change. A component that only sends takes only `post`, and a new message does not draw it again: `useConversation("general", (c) => c.post)`.

**A read-only person** cannot write here, so `Talk` hides the form and the buttons from them. While they are read-only, what they `post` stays in `outgoing` as `unsent`, `retry` leaves it there, and `stop` and `askAgain` return `false`.

A message has `parts`: `{ type: "text", text }`, or `{ type: "data", id, name, data }` for anything else your app or your agent wants to carry, like a tool call or an attachment. The relay carries the data and does not read it. The rest of a message:

| Field | What it is |
| --- | --- |
| `id`, `seq` | Its id, and its number in the conversation |
| `actor`, `by` | The id of who wrote it, and the person that an agent answered or acted for, or `null` |
| `at` | When the room saved it, in ms |
| `status` | `done`, or, in an answer that did not finish, `stopped`, `interrupted` or `failed` |
| `reason` | [Why it did not finish](https://github.com/netunolabs/relay/blob/main/docs/limits-and-errors.md#why-an-answer-did-not-finish) |
| `to` | The agents that it calls |
| `replyTo` | In an answer, the id of the question |

A message has the id of its author and not the name: take the name from your own users.

While the tab is open, a message in `outgoing` goes when the connection is back. After a reload it comes back as `unsent`, for up to 7 days, and goes only with `retry`: show it.

**Older messages** come from your server, which has them in its database or asks the relay with [`getMessages`](https://github.com/netunolabs/relay/blob/main/packages/server/README.md#act-in-a-room):

<!-- check page -->
```tsx
import { useConversation } from "@netunolabs/relay-client/react"

function Older() {
  const { messages, hasOlder, addOlder } = useConversation("general")
  const [first] = messages
  if (!hasOlder || !first) return null
  const load = async () => {
    const res = await fetch(`/api/messages?before=${first.seq}`)
    addOlder(await res.json())
  }
  return <button onClick={load}>Show older messages</button>
}
```

`addOlder` returns `false` if the page does not reach the first message here. Your database can be seconds behind the room: ask again.

**From outside the conversation**, `postIn` sends a message to one that is not on the screen:

<!-- check page -->
```tsx
import { postIn } from "@netunolabs/relay-client"
import { useRoom } from "@netunolabs/relay-client/react"

function AskForReview() {
  const room = useRoom()
  const ask = () =>
    postIn(room, "general", { text: "Review it", to: ["agent:reviewer"] })
  return <button onClick={ask}>Ask for a review</button>
}
```

## The doc

A room has one doc, a Yjs document with up to 100 fields. `useDocExtension(field, { seed, color })` ties a Tiptap editor to a field. It brings the edits and the cursors of the others, an undo that only undoes what this person did, and locks the editor for a read-only person. Two editors on the same screen use two fields.

<!-- check page -->
```tsx
import { useDocField } from "@netunolabs/relay-client/react/doc"
import { useDocExtension } from "@netunolabs/relay-client/tiptap"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"

function Title() {
  const title = useDocExtension("title", { seed: "heading", color: "#0a7d55" })
  const kit = StarterKit.configure({ undoRedo: false, trailingNode: false })
  const editor = useEditor({ extensions: [kit, title] })
  const { isReady, isEditable } = useDocField("title")
  if (!isReady) return <p>Opening…</p>
  return (
    <>
      <EditorContent editor={editor} />
      <button
        disabled={!isEditable}
        onClick={() => editor.chain().focus().undo().run()}
      >
        Undo
      </button>
    </>
  )
}
```

| Option | |
| --- | --- |
| `field` | The name of the field. Default: `default` |
| `seed` | The block an empty field starts with, by its name in the schema. Default: `paragraph` |
| `color` | The color of this person's cursor, `#rrggbb`. Default: the one of `colorOf` |

`useDocField(field)` returns `{ isReady, isEditable, isRefused }`. `isReady` is true when there is something to show, or the room said that the field is empty. `isRefused` is true if the doc already has 100 fields.

`useDoc()` returns the whole doc:

| Field | What it is |
| --- | --- |
| `doc`, `provider`, `key` | The Yjs document and what syncs it, both `null` while it is closed. `key` changes when the document is another one |
| `status` | The [connection](#the-connection) of the doc, which can stop by itself with the room open |
| `blocked` | `full`: the doc reached its limit. `day`: the room took what fits in a day. In both, only deleting still works |
| `save` | Like [`useSaveStatus`](#is-the-work-safe), only for the doc |
| `hasCopy` | `false`: this browser keeps no copy, and what is written offline is lost when the tab closes |
| `fields`, `unmerged` | What `useDocField` and `useUnmergedText` read |

<!-- check page -->
```tsx
import { useDoc } from "@netunolabs/relay-client/react/doc"

function DocNotice() {
  const blocked = useDoc((view) => view.blocked)
  const isGone = useDoc(
    ({ status }) => status.phase === "closed" && status.reason === "not_found",
  )
  if (isGone)
    return (
      <p role="alert">
        This doc was deleted, or you no longer have access to it.
      </p>
    )
  if (blocked) return <p role="alert">Delete something to write again.</p>
  return null
}
```

### The cursors of the others

They have the classes of Tiptap's collaboration carets, and need this much CSS:

```css
.collaboration-carets__caret {
  border-left: 2px solid;
  margin-inline: -1px;
  pointer-events: none;
  position: relative;
}
.collaboration-carets__label {
  bottom: 100%;
  color: white;
  font-size: 0.75rem;
  left: -2px;
  padding: 0.1rem 0.3rem;
  position: absolute;
  white-space: nowrap;
}
```

### Unmerged text

Sometimes what a person wrote cannot enter the doc: they lost the permission, the doc is full, or someone deleted the block they were writing in. It is kept in this browser as unmerged text. Show it, or they lose it without knowing.

`useUnmergedText(field)` returns `{ unmerged, discard }`. Without a field it brings all of it, and with `null` only what has no known field.

<!-- check page -->
```tsx
import { useUnmergedText } from "@netunolabs/relay-client/react/doc"
import type { Editor } from "@tiptap/react"

function Unmerged({ editor }: { editor: Editor }) {
  const { unmerged, discard } = useUnmergedText("body")
  return unmerged.map(({ id, text, blocks }) => (
    <aside key={id} role="alert">
      <p>This did not enter the doc:</p>
      <pre>{text}</pre>
      <button
        onClick={() => {
          if (editor.commands.insertContent(blocks)) discard(id)
        }}
      >
        Insert it again
      </button>
      <button onClick={() => discard(id)}>Discard</button>
    </aside>
  ))
}
```

Each item is `{ id, at, field, text, blocks, why }`. The `why` is `permission`, `editor` (this editor is too old), `access`, `full`, `day`, `too_big`, `overwritten` (someone deleted the block), `rebuilt`, `broken_copy`, or a problem in the edit itself: `gap`, `shape`, `conflict`, `clients` or `malformed`.

## Is the work safe?

`useSaveStatus()` puts together the doc, the unmerged text and the messages of the room, and returns the worst:

| Value | What it means |
| --- | --- |
| `saved` | The room saved everything |
| `saving` | On its way to the room, or not saved there yet. With no connection, on its way to this browser's disk |
| `local` | No connection, and kept in this browser |
| `unsaved` | Only in this tab: warn the person before they close it |

<!-- check page -->
```tsx
import { useSaveStatus } from "@netunolabs/relay-client/react"
import { useEffect } from "react"

function KeepTabOpen() {
  const save = useSaveStatus()
  useEffect(() => {
    if (save !== "unsaved") return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    addEventListener("beforeunload", warn)
    return () => removeEventListener("beforeunload", warn)
  }, [save])
  return <p>{save}</p>
}
```

The others see each character at once, and the room saves the doc every 2 s. So `saving` lasts while the person types, and `saved` comes about 2 s after the last character. If the room crashes before it saves, this tab sends again what was missing.

## The connection

`useRoomStatus()` returns the connection to the room. What comes with it depends on the `phase`:

| `phase` | What it means | What else comes |
| --- | --- | --- |
| `connecting` | Entering for the first time | |
| `live` | Inside, and can write | |
| `readonly` | Inside, only to read | `reason`: `permission`, or `editor` in the status of the doc |
| `offline` | It dropped, and comes back by itself | `since`, `code`, `isBrief` |
| `closed` | It stopped for good, until `client.retry()` | `reason` |

<!-- check page -->
```tsx
import { useRelayClient, useRoomStatus } from "@netunolabs/relay-client/react"

function Connection() {
  const status = useRoomStatus()
  const { retry } = useRelayClient()
  if (status.phase === "offline" && !status.isBrief)
    return <p role="alert">No connection. Trying to come back…</p>
  if (status.phase !== "closed") return null
  if (status.reason === "outdated")
    return <button onClick={() => location.reload()}>Reload the page</button>
  return <button onClick={retry}>Try again</button>
}
```

`isBrief` is true for the first 3 s and changes only once. Most drops end before that, so wait for it before you warn anyone.

| `reason` of a closed room | What happened |
| --- | --- |
| `unauthenticated` | Your server says that nobody is signed in. After the sign-in, call `retry` |
| `not_found` | This person has no access, or the room was deleted |
| `conflict` | Another person is signed in on this browser: reload the page |
| `outdated` | The relay no longer serves this version of the client: reload the page |
| `forbidden` | The relay does not accept the origin of this page |
| `too_big`, `bad_message` | The relay refused a frame of this tab. `retry` enters again |
| `signed_out` | The person signed out, here or in another tab |
| `disabled`, `stuck` | Only in the status of the doc: the relay is in `none` mode, or the doc does not accept the copy of this browser |

## What went wrong

`useRoomIssue(onIssue)` tells what is worth saying on the screen:

<!-- check page -->
```tsx
import type { RelayIssue } from "@netunolabs/relay-client"
import { useRoomIssue } from "@netunolabs/relay-client/react"
import { useState } from "react"

function Problems() {
  const [last, setLast] = useState<RelayIssue | null>(null)
  useRoomIssue(setLast)
  if (!last) return null
  return (
    <p role="alert">
      {last.source}: {last.code}
    </p>
  )
}
```

| `source` | `code` | What else comes |
| --- | --- | --- |
| `room` | A `reason` of the table above | |
| `conversation` | `unavailable`, `limited`, `not_found`, `disabled` | `conversation` |
| `doc` | `unavailable`, `limited`, `not_found`, `disabled` | |
| `message` | `busy` (the queue of the agent is full), `day`, `conflict`, `malformed`, `expired` (older than 7 days), `unsent` | `conversation`, `id` |
| `field` | `limited` (100 fields already), `invalid_content` (this editor cannot draw what is in the field) | `field`, `detail` for your log |
| `unmerged` | The `why` of the [unmerged text](#unmerged-text) | `field` |
| `presence` | `too_big` | |
| `event` | `too_big`, `malformed` (a bad list in `to`) | |

A message that never left this tab is no issue. One that is too long is in `outgoing` as `refused`, with the code `too_big`. For one with too many parts or agents, `post` returns `null`.

The [page of limits and errors](https://github.com/netunolabs/relay/blob/main/docs/limits-and-errors.md) has the number behind each one, and every code with which the relay closes a connection.

## Tickets

A ticket lets one tab open one connection to one room. The client asks for a new one each time it enters or comes back.

**`devTicket(url, options)`** gets tickets from `relay start`. It only works on your computer, for a page that is on your computer too. Each tab is a person with a random name, and a reload keeps the person.

<!-- check page -->
```ts
import { devTicket } from "@netunolabs/relay-client"

const anyone = devTicket("http://127.0.0.1:8790")
const reader = devTicket("http://127.0.0.1:8790", {
  user: "bia",
  name: "Bia",
  level: "read",
})
```

**`ticketFrom(url, person, init)`** asks your server, at the route where it has [`createTicketHandler`](https://github.com/netunolabs/relay/blob/main/packages/server/README.md#give-out-tickets). `person` is who your page thinks is signed in: if the server says it is someone else, the room closes with `conflict`. `init` goes to `fetch`, for a header like the one below. If your server is on another origin, `{ credentials: "include" }` sends its cookies, and your server answers the `OPTIONS` request itself and adds the CORS headers: `createTicketHandler` only answers `POST`.

<!-- check page -->
```ts
import { ticketFrom } from "@netunolabs/relay-client"

const ticket = ticketFrom("/api/relay/ticket", "user:ana", {
  headers: { "x-csrf-token": "…" },
})
```

**Your own function** also works, for a request of another shape. When it fails, throw what `ticketError` makes of the response. The client stops if the body says `{ "code": "unauthenticated" }`, `not_found` or `conflict`. After anything else it tries again, and waits at least what `Retry-After` asks.

<!-- check page -->
```ts
import {
  type Ticket,
  type TicketSource,
  ticketError,
} from "@netunolabs/relay-client"

const ticket: TicketSource = async ({ room, signal }) => {
  const res = await fetch(`/rooms/${room}/ticket`, { method: "POST", signal })
  if (!res.ok) throw await ticketError(res)
  return (await res.json()) as Ticket
}
```

The `code` of a `TicketError` is the one in the body, or `http_` and the status if there is none.

Give the provider the person as well: `<RelayProvider ticket={ticket} person="user:ana">`. To say the reason without a response, throw `new TicketError("unauthenticated")`.

## What your app needs to do

- **Take the tickets from your server.** `devTicket` stops working when the page leaves your computer.
- **Turn off the `undoRedo` of `StarterKit`.** It would also undo what the others wrote. The extension brings its own.
- **Raise `editorVersion`** each time the schema of the editor gains a block or an attribute, together with the `editorVersion` of the tickets on your server. Without it, an open tab with the old editor deletes what it does not know.
- **Warn before the tab closes** when `useSaveStatus()` is `unsaved`.
- **Show the [unmerged text](#unmerged-text)**, and let the person insert it again.
- **Show the [closed room](#the-connection)**, and ask to reload the page when the reason is `outdated`.
- **Read your data again in the `onEnter`** of `useRoomEvent`. A lost event does not come back.
- **Call `client.retry()` after the person signs in again,** and `client.signOut()` when they sign out.

## Without React

`RelayClient` keeps the rooms of a tab. A room, a conversation and the doc each come in a handle: `it` is the thing itself, `get()` is what there is now, and `subscribe(listener)` opens it and tells you each time it changes. The first one to subscribe opens it, and it closes a little after the last one leaves.

<!-- check page -->
```ts
import {
  conversationIn,
  devTicket,
  postIn,
  RelayClient,
} from "@netunolabs/relay-client"

const client = new RelayClient({ ticket: devTicket("http://127.0.0.1:8790") })
const room = client.room("my-room", { initialPresence: { cursor: null } })

const leave = room.subscribe(() => {
  const { status, people, me, save } = room.get()
  console.log(status.phase, people.length, me.name, save)
})

room.it.onEnter.add(() => console.log("entered"))
room.it.onEvent.add((event, { from }) => console.log(event, from?.name))
room.it.onIssue.add(({ source, code }) => console.warn(source, code))
room.it.share({ cursor: { x: 10, y: 20 } })

const general = conversationIn(room.it, "general")
const close = general.subscribe(() => {
  const { messages, answering } = general.get()
  console.log(messages.length, answering.length)
})
general.it.post({ text: "Hi!", to: ["agent:echo"] })
postIn(room.it, "notes", { text: "Not on the screen" })

function stop() {
  close()
  leave()
  client.close()
}
```

| `RelayClient` | |
| --- | --- |
| `new RelayClient({ ticket, person, graceMs })` | The options of `RelayProvider`. It opens nothing yet |
| `client.room(id, { initialPresence })` | The handle of a room, one per tab |
| `client.retry()` | Opens again the rooms that closed for good |
| `client.signOut()` | Closes everything and deletes this person's data from the browser. For another person, create another client |
| `client.close()` | Closes the rooms, and keeps the data |

A conversation has the fields and the functions of [`useConversation`](#conversations): the fields in `get()`, the functions in `it`.

The doc is in `docIn`, and gives you the Yjs document. With no editor, this is all it needs: `npm install yjs y-protocols`. Open a field to write in it, or watch it to only read it:

<!-- check page -->
```ts
import { devTicket, RelayClient } from "@netunolabs/relay-client"
import { docIn } from "@netunolabs/relay-client/doc"

const client = new RelayClient({ ticket: devTicket("http://127.0.0.1:8790") })
const room = client.room("my-doc")
const doc = docIn(room.it, { editorVersion: 1, atoms: [] })

doc.subscribe(() => {
  const { doc: ydoc, fields, unmerged, blocked } = doc.get()
  const body = ydoc?.getXmlFragment("body")
  console.log(body?.toString(), fields.get("body")?.isReady, blocked)
  for (const { id, text } of unmerged) {
    console.log("did not enter the doc:", text)
    doc.it.discard(id)
  }
})
const closeField = doc.it.openField("body", "paragraph")
```

`DocView` has the fields of [`useDoc`](#the-doc). `docIn` with another `editorVersion` keeps the first one: it counts when the tab opens the doc.

### Only the connection

`RelaySocket` opens the WebSocket, comes back by itself and asks for a new ticket each time. The frames are yours to read: their types are in [`@netunolabs/relay-server/protocol`](https://github.com/netunolabs/relay/blob/main/packages/server/README.md#the-protocol). It also runs in Node 22.

<!-- check page -->
```ts
import { ticketFrom } from "@netunolabs/relay-client"
import { RelaySocket } from "@netunolabs/relay-client/socket"

const ticket = ticketFrom("https://app.acme.com/api/relay/ticket", "user:ana")

const socket = new RelaySocket({
  room: "my-room",
  ticket: (signal) => ticket({ room: "my-room", signal }),
  onMessage: (data) => {
    if (typeof data === "string") console.log(JSON.parse(data))
  },
  onStatus: (status, reason, code) => {
    console.log(status, reason, code)
    if (status === "connected")
      socket.send(JSON.stringify({ t: "here", state: { cursor: null } }))
  },
})

socket.connect()
```

| Option | |
| --- | --- |
| `ticket`, `onMessage` | Required. Text frames are JSON, and binary frames are the doc |
| `room` | The room you asked for: a ticket for another one opens nothing |
| `query` | What to open along with the connection, as `[name, value]` pairs |
| `onStatus` | `connecting`, `connected`, `disconnected` (comes back by itself) or `denied` (stopped). `code` says why the relay closed, or `null` |
| `onLevel` | The level of the ticket, before each connection opens |
| `headers` | Outside the browser, which sends the `origin` itself |
| `pingMs` | The time between pings. Default: 25,000 |

`send` returns `false` when there is no connection, and does not keep what it could not send. `disconnect` closes the connection, `connect` opens it again, and `destroy` ends it.

## License

[MIT](https://github.com/netunolabs/relay/blob/main/LICENSE). The code of others inside this package is listed in its `THIRD_PARTY_NOTICES.md`.
