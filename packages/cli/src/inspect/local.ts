import { join } from "node:path"
import type {
  ConversationState,
  DocState,
  PeopleState,
} from "@netunolabs/relay-contract"
import { conversationBlock, DOC } from "@netunolabs/relay-contract"
import type { Relay } from "@netunolabs/relay-server"
import manifest from "../../package.json" with { type: "json" }
import type { Folder } from "../local/folder.ts"
import { RUNTIME_FILE } from "../local/leftover.ts"
import type { Lines } from "../local/lines.ts"
import type { Outbound } from "../local/outbound.ts"
import type { Settings } from "../local/settings.ts"
import { Calls } from "./calls.ts"
import { conversationViewOf, docViewOf } from "./content.ts"
import { Names } from "./disk/names.ts"
import { Queries } from "./disk/queries.ts"
import { Reader } from "./disk/reader.ts"
import { Rooms } from "./disk/rooms.ts"
import { Shelves } from "./disk/shelves.ts"
import { Recorder } from "./frames/recorder.ts"
import type { Logbook } from "./logbook.ts"
import type {
  CallsAsk,
  Chaos,
  FramesAsk,
  LiveMessage,
  LogsAsk,
  Panel,
  Shelf,
  Source,
  SqlAsk,
  Status,
} from "./protocol.ts"
import { Pump } from "./pump.ts"
import { notFound } from "./refused.ts"
import { infoOf, peopleOf, type RawInfo } from "./room-info.ts"

const PANELS: Panel[] = [
  ...(["rooms", "people", "content", "frames"] as const),
  ...(["calls", "logs", "metrics", "sql", "chaos"] as const),
]

/** In the folder of the rooms: `--reset` deletes both together. */
const NAMES_FILE = "room-names.txt"

export interface LocalParts {
  settings: Pick<Settings, "url" | "mode" | "api" | "agent">
  folder: Pick<Folder, "path" | "state">
  lines: Lines
  outbound: Outbound
  logbook: Logbook
  /** Talks to the door, with the secrets of the folder. */
  relay: Relay
  chaos: Chaos
}

/** Everything the screen knows about the `start` that is running. */
export class LocalSource implements Source {
  readonly chaos: Chaos
  private readonly about: Status
  private readonly relay: Relay
  private readonly logbook: Logbook
  private readonly recorder: Recorder
  private readonly called: Calls
  private readonly pump: Pump
  private readonly disk: Rooms
  private readonly queries: Queries
  /** One for the lists, and another for a person's SQL, which can be slow. */
  private readonly readers = [new Reader(), new Reader()] as const

  constructor(parts: LocalParts) {
    const { settings, folder, lines, outbound, logbook, relay, chaos } = parts
    const { url, mode, api, agent } = settings
    this.about = {
      ...{ place: "local", version: manifest.version, url, mode },
      ...{ api: api?.href ?? null, agent: `${agent ?? api ?? ""}` || null },
      ...{ folder: folder.path, at: Date.now(), panels: PANELS },
    }
    const shelves = new Shelves(folder.state)
    const [forLists, forSql] = this.readers
    const birth = join(folder.path, RUNTIME_FILE)
    this.relay = relay
    this.chaos = chaos
    this.logbook = logbook
    const names = new Names(join(folder.state, NAMES_FILE))
    // Any site can knock on this port: only a room that let someone in is worth a line on disk.
    this.recorder = new Recorder(lines, (room) => names.meet(room))
    this.called = new Calls(outbound)
    this.disk = new Rooms(shelves, forLists, birth, names)
    this.queries = new Queries(shelves, forSql)
    this.pump = new Pump({
      ...{ status: this.about, recorder: this.recorder, calls: this.called },
      ...{ logbook, rooms: this.disk, chaos },
    })
  }

  async status() {
    return this.about
  }

  async rooms() {
    const connections = new Map<string, number>()
    for (const { room } of this.recorder.lines()) {
      if (room) connections.set(room, (connections.get(room) ?? 0) + 1)
    }
    return { rooms: await this.disk.list(connections), hasMore: false }
  }

  async lines() {
    return { lines: this.recorder.lines() }
  }

  async info(room: string) {
    const raw = await this.ask<RawInfo>(room, "info")
    return infoOf(raw, await this.disk.blocksOf(room))
  }

  async people(room: string) {
    const state = await this.ask<PeopleState>(room, "people")
    await this.recorder.settled()
    return { people: peopleOf(state, this.recorder.lines()) }
  }

  async doc(room: string) {
    return docViewOf(await this.ask<DocState>(room, "state", { block: DOC }))
  }

  async conversation(room: string, conversation: string) {
    const block = conversationBlock(conversation)
    return conversationViewOf(
      await this.ask<ConversationState>(room, "state", { block }),
    )
  }

  async history(
    room: string,
    conversation: string,
    { before, max }: { before?: number; max?: number },
  ) {
    const asked = {
      ...(before === undefined ? {} : { before }),
      ...(max === undefined ? {} : { max }),
    }
    await this.need(room)
    const kept = this.relay.room(room).conversation(conversation)
    return { messages: await kept.getMessages(asked) }
  }

  async tables(room: string, of: Shelf) {
    return { tables: await this.queries.tables(room, of) }
  }

  async frames(ask: FramesAsk) {
    await this.recorder.settled()
    return this.recorder.rows(ask)
  }

  async frame(n: number) {
    const frame = this.recorder.find(n)
    if (frame) return frame
    throw notFound("this frame is no longer in memory")
  }

  async calls(ask: CallsAsk) {
    return this.called.rows(ask)
  }

  async call(n: number) {
    const call = this.called.find(n)
    if (call) return call
    throw notFound("this call is no longer in memory")
  }

  async logs(ask: LogsAsk) {
    return this.logbook.rows(ask)
  }

  async metrics() {
    return { metrics: this.logbook.metrics() }
  }

  sql(ask: SqlAsk) {
    return this.queries.run(ask)
  }

  live(hear: (message: LiveMessage) => void) {
    return this.pump.listen(hear)
  }

  async close() {
    this.pump.close()
    this.recorder.close()
    this.called.close()
    for (const reader of this.readers) reader.close()
  }

  private async ask<T>(room: string, action: string, payload = {}) {
    await this.need(room)
    return this.relay.room(room).ask<T>(action, payload)
  }

  /** To ask a room that does not exist would create it. */
  private async need(room: string) {
    if (await this.disk.has(room)) return
    throw notFound(`there is no room ${room} on this computer`)
  }
}
