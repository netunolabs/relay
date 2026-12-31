import {
  agentsOf,
  type Block,
  type BlockState,
  type LogEntry,
  type Message,
  type SnapshotAnswer,
  type SnapshotCall,
  type SyncAnswer,
  type SyncBatch,
} from "@netunolabs/relay-contract"
import { need } from "./error.ts"

/** What to answer to a batch, and the entries in it that were not here yet. */
export interface Appended {
  answer: SyncAnswer
  fresh: LogEntry[]
}

/**
 * Keeps the rooms for the app, in `api` mode: `relay.handler({ ...store, turn })`. Each method that
 * writes is a transaction.
 */
export interface RelayStore {
  /** What a cold block needs to come back, or `null` if it was deleted. */
  state(ask: { room: string; block: Block }): Promise<BlockState | null>
  sync(batch: SyncBatch): Promise<SyncAnswer>
  /** `null` means "not yet": the snapshot counts on entries that did not arrive here. */
  snapshot(call: SnapshotCall): Promise<SnapshotAnswer | null>
  /** `sync`, and which entries are new: use them to stop an agent, or to tell someone. */
  append(batch: SyncBatch): Promise<Appended>
  /** In order: the last ones, or the ones before a `seq`. Without `max`, all of them. */
  getMessages(
    room: string,
    conversation: string,
    page?: { before?: number; max?: number },
  ): Promise<Message[]>
  /** Who every message from a person calls. Do it before the conversation's `setAgents`, in the relay. */
  setConversationAgents(
    room: string,
    conversation: string,
    agents: string[],
  ): Promise<void>
  /** Deletes the whole room, for good. Do it before the room's `delete`, in the relay. */
  deleteRoom(room: string): Promise<void>
  /** Do it before the room's `deleteDoc`, in the relay. */
  deleteDoc(room: string): Promise<void>
  /** Do it before the conversation's `delete`, in the relay. */
  deleteConversation(room: string, conversation: string): Promise<void>
  /** When the room was deleted, or this block of it, if it was. */
  deletedAt(room: string, block?: Block): Promise<number | null>
}

/** What comes back of a cold conversation, in messages and in characters. The newest one always goes. */
export const HISTORY = { rows: 50, chars: 2_000_000 }

/** For how long someone can still repeat a message that stayed in the browser. */
export const REPEATABLE_MS = 30 * 86_400_000
/** How many of those come back: the room saves one row per id. */
export const MAX_REPEATABLE = 10_000

/** With a list that the room refuses, the conversation would never open again. */
export function assertAgents(agents: string[]) {
  need(!!agentsOf(agents), "there can be up to 3 agents, each one `agent:<id>`")
}
