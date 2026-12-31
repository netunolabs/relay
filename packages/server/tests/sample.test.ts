import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { expect, onTestFinished, test } from "vitest"
import {
  createTicketHandler,
  Relay,
  type RelayOptions,
  type Ticket,
  type TurnLine,
  type TurnRequest,
} from "../src/index.ts"
import { memoryStore } from "../src/memory.ts"
import { toNode } from "../src/node.ts"
import { CALLBACK_SECRET, FakeRelay, KEY, ROOM, SECRET } from "./fake-relay.ts"

/** The whole server of an app: who enters, an agent that answers, and what it does in the room. */
function appWith(options: RelayOptions) {
  const relay = new Relay(options)
  const roomsOf = new Map<string, Set<string>>()
  const note = (person: string, room: string) =>
    roomsOf.set(person, (roomsOf.get(person) ?? new Set()).add(room))

  const tickets = createTicketHandler({
    relay,
    editorVersion: 1,
    kicks: "rooms",
    authenticate: () => ({ person: "user:ana", name: "Ana" }),
    note: ({ person }, room) => note(person, room),
    now: () => Date.now(),
    levelOf: () => "write",
  })

  async function* turn({
    conversation,
    messages,
  }: TurnRequest): AsyncGenerator<TurnLine> {
    const delta = `Read ${messages.length} in ${conversation}. `
    yield { type: "text", delta }
    yield { type: "text", delta: "Done." }
    yield { type: "finish" }
  }
  const callbacks = relay.handler({ ...memoryStore(), turn })

  async function review(id: string) {
    const room = relay.room(id)
    note("user:ana", room.id)
    const permit = { actor: "agent:reviewer", by: "user:ana", iat: Date.now() }
    const presence = { cursor: null }
    await room.showAgent({ ...permit, name: "Reviewer", presence })
    await room.conversation("general").post({ ...permit, text: "Done." })
    await room.broadcast({ type: "tasks-changed" })
    await room.hideAgent(permit)
    const people = await room.getPeople()
    return people.map(
      ({ name, connections }) => `${name} (${connections.length})`,
    )
  }

  async function remove(person: string) {
    const rooms = [...(roomsOf.get(person) ?? [])]
    if (rooms.length) await relay.kick({ who: [person], rooms, at: Date.now() })
  }

  const handler = (request: Request) =>
    new URL(request.url).pathname === "/api/relay/ticket"
      ? tickets(request)
      : callbacks(request)
  return { server: createServer(toNode(handler)), review, remove }
}

test("a whole server, with the same words as the page", async () => {
  const fake = await FakeRelay.open()
  const { server, review, remove } = appWith({
    ...{ url: fake.url, key: KEY.privateJwk },
    ...{ secret: SECRET, callbackSecret: CALLBACK_SECRET },
  })
  await once(server.listen(0, "127.0.0.1"), "listening")
  onTestFinished(() => void server.close())
  const { port } = server.address() as AddressInfo
  const home = `http://127.0.0.1:${port}`

  const ask = async () => {
    const res = await fetch(`${home}/api/relay/ticket`, {
      method: "POST",
      body: JSON.stringify({ room: ROOM, person: "user:ana" }),
    })
    return (await res.json()) as Ticket
  }
  const [first, late] = [await ask(), await ask()]
  expect(await fake.knock(first.ticket)).toBe("entered")

  const state = { cursor: null }
  const ana = { actor: "user:ana", name: "Ana", level: "write" } as const
  fake
    .room()
    .people.push(
      { ...ana, id: "c1", state, kit: null },
      { ...ana, id: "c2", state, kit: null },
    )
  expect(await review(ROOM)).toEqual(["Ana (2)"])
  const { shown, messages, events } = fake.room()
  expect(shown.map(({ ttlMs }) => ttlMs)).toEqual([30_000, 0])
  expect(messages).toMatchObject([
    { conversation: "general", actor: "agent:reviewer", by: "user:ana" },
  ])
  expect(events).toEqual([{ event: { type: "tasks-changed" } }])

  const url = `${home}/internal/relay/turn`
  const asked = {
    ...{ room: ROOM, conversation: "general", turn: "t1", agent: "agent:echo" },
    ...{ by: "user:ana", replyTo: "m1" },
    messages: [
      {
        ...{ id: "m1", seq: 1, actor: "user:ana", by: null, at: 1 },
        ...{ parts: [{ type: "text", text: "hi" }], status: "done" },
      },
    ],
  } satisfies TurnRequest
  const body = JSON.stringify(asked)
  const headers = await signedHeaders(CALLBACK_SECRET, "POST", url, body)
  const answered = await fetch(url, { method: "POST", headers, body })
  expect(await answered.text()).toContain("Read 1 in general. ")

  await remove("user:ana")
  expect(await fake.knock(late.ticket)).toBe("kicked")
})
