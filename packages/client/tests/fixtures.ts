import type {
  Here,
  InitFrame,
  Level,
  Message,
} from "@netunolabs/relay-contract"
import { vi } from "vitest"
import {
  RelayClient,
  type RelayClientOptions,
  type RoomOptions,
  type TicketSource,
} from "../src/index.ts"
import { FakeSocket } from "./fake-socket.ts"

export const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** With the clock stopped, a fake network and the middle of the random pick in each wait. */
export function setUp() {
  vi.useFakeTimers()
  vi.spyOn(Math, "random").mockReturnValue(0.5)
  FakeSocket.install({ answers: true })
}

const clients: RelayClient[] = []

export function tearDown() {
  for (const client of clients.splice(0)) client.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
}

export function ticketing() {
  let asked = 0
  return vi.fn<TicketSource>(async ({ room }) => ({
    ticket: `t${++asked}`,
    url: "wss://relay.test",
    room,
    level: "write",
  }))
}

export function clientOf(options: Partial<RelayClientOptions> = {}) {
  const ticket = ticketing()
  const client = new RelayClient({ person: "user:ana", ticket, ...options })
  clients.push(client)
  return { client, ticket }
}

export const ROOM = "wiki:acme:42"

export const here = (
  id: string,
  name: string,
  state: unknown = null,
  kit: unknown = null,
  level: Level = "write",
): Here => ({
  ...{ id, actor: `user:${name}`, name, level, state, kit },
})

export const init = (
  people: Here[] = [here("c1", "ana")],
  level: Level = "write",
): InitFrame => ({ t: "init", me: people[0]?.id ?? "", level, people })

export interface Entering extends RoomOptions, Partial<RelayClientOptions> {
  people?: Here[]
  level?: Level
}

/** A room with someone in it, and the connection already accepted. */
export async function entered({
  people,
  level,
  initialPresence,
  ...options
}: Entering = {}) {
  const { client, ticket } = clientOf(options)
  const handle = client.room(ROOM, { initialPresence })
  const heard = vi.fn()
  const leave = handle.subscribe(heard)
  await pass(0)
  FakeSocket.current.accept(init(people, level))
  return { client, ticket, handle, room: handle.it, heard, leave }
}

export const message = (
  seq: number,
  extra: Partial<Message> = {},
): Message => ({
  id: `m${seq}`,
  seq,
  actor: "user:bruno",
  by: null,
  at: 1_000 + seq,
  parts: [{ type: "text", text: `message ${seq}` }],
  status: "done",
  ...extra,
})
