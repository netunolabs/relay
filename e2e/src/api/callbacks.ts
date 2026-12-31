import {
  type Message,
  messageOf,
  type RelayHandlers,
} from "@netunolabs/relay-server"
import type { Access } from "./access.ts"
import type { Cast } from "./agent.ts"
import type { Meter } from "./meter.ts"
import type { Runs } from "./runs.ts"
import type { Store } from "./store.ts"
import { answer } from "./turns.ts"

export interface Office {
  access: Access
  store: Store
  cast: Cast
  runs: Runs
  meter?: Meter
  /** The messages of a conversation before a `seq`, in order. */
  history(
    room: string,
    conversation: string,
    before?: number,
  ): Promise<Message[]>
}

/** What the relay asks of an API that keeps the rooms. */
export const callbacks = (office: Office): RelayHandlers => ({
  ...office.store,
  sync: async (batch) => {
    const { answer, fresh } = await office.store.append(batch)
    // A repeated batch carries the old time: measured again, it would look like a delay.
    if (fresh.length) office.meter?.stored(batch.block, fresh)
    // The message of an answer has the id of its turn: once here, the room stopped listening.
    const messages = fresh.flatMap((entry) => messageOf(entry) ?? [])
    for (const { id } of messages) office.runs.stop(id)
    return answer
  },
  turn: (request, signal) => answer(office, request, signal),
})

/** What it asks of an API that only has the agents. Everything else gets `disabled`. */
export const agentsOnly = (office: Office): RelayHandlers => ({
  turn: (request, signal) => answer(office, request, signal),
})
