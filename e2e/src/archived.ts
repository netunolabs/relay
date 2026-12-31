import {
  type Block,
  conversationBlock,
  DOC,
  type Gone,
  type LogEntry,
} from "@netunolabs/relay-contract"
import {
  type Message,
  messageOf,
  type Relay,
  type Snapshot,
} from "@netunolabs/relay-server"
import type { Kept, Store } from "./api/store.ts"

/** What a scenario reads of a kept room, or changes without opening it. */
export interface Shelf extends Pick<Store, "block" | "totals"> {
  /** When the room was deleted, if it was. */
  goneAt(room: string): Promise<number | null>
  /** The agents that every message of a person calls in this conversation. */
  setAgents(room: string, conversation: string, agents: string[]): Promise<void>
  /** The messages of a conversation, in order: the last ones, or the ones before a `seq`. */
  messages(
    room: string,
    conversation: string,
    before?: number,
    max?: number,
  ): Promise<Message[]>
}

/** What the `archive` action answers. */
interface Inside {
  last: number
  /** The ones not pruned yet: a snapshot takes the doc entries it covers. */
  rows: LogEntry[]
  snapshot: Snapshot | null
  clients: [number, string][]
  gone: Gone | null
}

const keptOf = ({ last, rows, snapshot, clients }: Inside): Kept => ({
  ...{ last, snapshot, text: {}, versions: [] },
  rows: new Map(rows.map((row) => [row.seq, row])),
  clients: new Map(clients),
})

/**
 * The rooms kept in the relay itself, in the format of the API database. It reads what is in the
 * archive, not what the room still has to deliver.
 */
export function archived(relay: Relay): Shelf {
  const inside = (room: string, block: Block) =>
    relay.room(room).ask<Inside>("archive", { block }, true)
  const block = async (room: string, block: Block) =>
    keptOf(await inside(room, block))
  return {
    block,
    async goneAt(room) {
      const { gone } = await inside(room, DOC)
      return gone?.room ? gone.at : null
    },
    setAgents: (room, conversation, agents) =>
      relay.room(room).conversation(conversation).setAgents(agents),
    async messages(room, conversation, before = Infinity, max = Infinity) {
      const { rows } = await block(room, conversationBlock(conversation))
      return [...rows.values()]
        .filter(({ seq }) => seq < before)
        .flatMap((row) => messageOf(row) ?? [])
        .slice(-max)
    },
    /** Of one room only: there is no list of them. */
    async totals(room) {
      const info = relay.room(room).ask<{ blocks: object }>("info")
      const { blocks } = await info
      const names = Object.keys(blocks) as Block[]
      return Promise.all(
        names.map(async (name) => {
          const { last, rows } = await block(room, name)
          return { room, block: name, last, rows: rows.size }
        }),
      )
    },
  }
}
