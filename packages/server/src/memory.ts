import {
  type Block,
  type BlockState,
  conversationBlock,
  conversationOf,
  DOC,
  judge,
  type LogEntry,
  type Message,
  type Snapshot,
  type SnapshotAnswer,
  type SnapshotCall,
  type SyncBatch,
} from "@netunolabs/relay-contract"
import { messageOf } from "./message.ts"
import {
  type Appended,
  assertAgents,
  HISTORY,
  MAX_REPEATABLE,
  REPEATABLE_MS,
  type RelayStore,
} from "./store.ts"

export type { Appended, RelayStore } from "./store.ts"

/** A doc that stopped changing for a while. */
export interface Version extends Snapshot {
  /** The time of the last edit in it. */
  at: number
  text: Record<string, string>
}

/** Everything that is kept of a block. */
export interface Kept {
  last: number
  rows: Map<number, LogEntry>
  snapshot: Snapshot | null
  /** The plain text of each field in the snapshot: this is where search looks. */
  text: Record<string, string>
  versions: Version[]
  /** Who owns each clientID. The first one to use it is the owner. */
  clients: Map<number, string>
}

/** Gone with the process: it is for a test, not for a live API. */
export interface MemoryStore extends RelayStore {
  /** What there is of a block, for a test to check. */
  block(room: string, block: Block): Kept
  /** The blocks that someone already wrote in. */
  blocks(): { room: string; block: Block }[]
  /** Forgets everything, and also what was deleted. */
  clear(): void
}

const blank = (): Kept => ({
  last: 0,
  rows: new Map(),
  snapshot: null,
  text: {},
  versions: [],
  clients: new Map(),
})

/** The last entries, up to either of the two limits. The newest one always goes. */
function newest(rows: LogEntry[]): LogEntry[] {
  let chars = 0
  const over = rows.findLastIndex(({ data }, i) => {
    chars += data.length
    return rows.length - i > HISTORY.rows || chars > HISTORY.chars
  })
  return rows.slice(Math.min(over + 1, rows.length - 1))
}

const keyOf = (room: string, block: Block) => `${room} ${block}`

/** An `await` in the middle of a method would break its transaction. */
class Memory implements MemoryStore {
  private readonly kept = new Map<string, Kept>()
  /** When each room, and each block, was deleted. */
  private readonly deleted = new Map<string, number>()
  /** The agents that each conversation always calls. */
  private readonly agents = new Map<string, string[]>()

  block = (room: string, block: Block): Kept =>
    this.kept.get(keyOf(room, block)) ?? blank()

  blocks = () =>
    [...this.kept.keys()].map((key) => {
      const [room = "", block] = key.split(" ") as [string, Block]
      return { room, block }
    })

  clear = () => {
    for (const all of [this.kept, this.deleted, this.agents]) all.clear()
  }

  append = async (batch: SyncBatch): Promise<Appended> => {
    const { room, block, entries } = batch
    const gone = this.goneOf(room, block)
    if (gone) return { answer: gone, fresh: [] }
    const kept = this.block(room, block)
    const answer = judge(batch, kept.last, (seq) => kept.rows.get(seq))
    if (answer.outcome !== "stored") return { answer, fresh: [] }
    const fresh = entries.filter(({ seq }) => seq > kept.last)
    for (const entry of fresh) {
      kept.rows.set(entry.seq, entry)
      for (const client of entry.binds ?? [])
        if (!kept.clients.has(client)) kept.clients.set(client, entry.actor)
    }
    kept.last = answer.last
    this.kept.set(keyOf(room, block), kept)
    return { answer, fresh }
  }

  sync = async (batch: SyncBatch) => (await this.append(batch)).answer

  snapshot = async (call: SnapshotCall): Promise<SnapshotAnswer | null> => {
    const { room, version, text, ...snapshot } = call
    const gone = this.goneOf(room, DOC)
    if (gone) return gone
    const kept = this.block(room, DOC)
    const { upto } = snapshot
    if (upto > kept.last) return null
    if (!kept.snapshot || upto > kept.snapshot.upto)
      Object.assign(kept, { snapshot, text })
    // A snapshot already kept can come back marked as a version, and the same version can repeat.
    if (version && !kept.versions.some((v) => v.upto === upto)) {
      const at = kept.rows.get(upto)?.at ?? Date.now()
      kept.versions.push({ ...snapshot, text, at })
    }
    this.kept.set(keyOf(room, DOC), kept)
    return { outcome: "stored" }
  }

  state = async ({
    room,
    block,
  }: {
    room: string
    block: Block
  }): Promise<BlockState | null> => {
    if (this.goneOf(room, block)) return null
    const { last, rows, snapshot, clients } = this.block(room, block)
    const upto = snapshot?.upto ?? 0
    const after = [...rows.values()].filter((e) => e.seq > upto)
    const state = { last, snapshot, clients: [...clients] }
    const conversation = conversationOf(block)
    if (conversation === null) return { ...state, entries: after }
    const entries = newest(after)
    const ids = this.idsOf(room, conversation, entries[0]?.seq)
    const agents = this.agents.get(keyOf(room, block)) ?? []
    return { ...state, entries, ids, agents }
  }

  // Without them, the room would save again an old message that someone repeats.
  private idsOf(
    room: string,
    conversation: string,
    before: number | undefined,
  ): [string, number, string][] {
    const since = Date.now() - REPEATABLE_MS
    return this.said(room, conversation, before)
      .filter(({ at }) => at >= since)
      .slice(-MAX_REPEATABLE)
      .map(({ id, seq, actor }) => [id, seq, actor])
  }

  getMessages = async (
    room: string,
    conversation: string,
    { before, max = Infinity }: { before?: number; max?: number } = {},
  ): Promise<Message[]> =>
    max > 0 ? this.said(room, conversation, before).slice(-max) : []

  private said(
    room: string,
    conversation: string,
    before = Infinity,
  ): Message[] {
    return [...this.block(room, conversationBlock(conversation)).rows.values()]
      .filter((e) => e.seq < before)
      .flatMap((e) => messageOf(e) ?? [])
  }

  setConversationAgents = async (
    room: string,
    conversation: string,
    agents: string[],
  ) => {
    assertAgents(agents)
    this.agents.set(keyOf(room, conversationBlock(conversation)), agents)
  }

  deleteRoom = async (room: string) => {
    for (const all of [this.kept, this.agents])
      for (const key of all.keys())
        if (key.startsWith(`${room} `)) all.delete(key)
    this.mark(room)
  }

  deleteDoc = async (room: string) => this.deleteBlock(room, DOC)

  deleteConversation = async (room: string, conversation: string) =>
    this.deleteBlock(room, conversationBlock(conversation))

  deletedAt = async (room: string, block?: Block): Promise<number | null> =>
    this.deleted.get(room) ??
    (block && this.deleted.get(keyOf(room, block))) ??
    null

  private deleteBlock(room: string, block: Block) {
    const key = keyOf(room, block)
    this.kept.delete(key)
    this.agents.delete(key)
    this.mark(key)
  }

  // When it is deleted again, the first time counts.
  private mark(key: string) {
    if (!this.deleted.has(key)) this.deleted.set(key, Date.now())
  }

  private goneOf(room: string, block: Block) {
    const all = this.deleted.get(room)
    if (all !== undefined)
      return { outcome: "gone", at: all, room: true } as const
    const at = this.deleted.get(keyOf(room, block))
    return at === undefined ? null : ({ outcome: "gone", at } as const)
  }
}

/** A store that lives in the memory of this process, for the tests of an app. */
export const memoryStore = (): MemoryStore => new Memory()
