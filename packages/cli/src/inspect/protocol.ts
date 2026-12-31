import type {
  Block,
  Blocked,
  Here,
  Message,
  Turn,
  Waiting,
} from "@netunolabs/relay-contract"
import type { Delay } from "../local/way.ts"

/** Where the screen opens, on the same port as the relay. */
export const PAGE = "/_inspect"
/** What comes before each route of `Routes`. */
export const API = "/_inspect/api"
/** The live WebSocket. The screen only listens: each message is a `LiveMessage` in JSON. */
export const LIVE = "/_inspect/live"
/** Every `POST` carries this header, with any value: a form from another site cannot set it. */
export const ACT_HEADER = "x-realtime-inspect"

export const MAX_FRAMES = 5_000
export const MAX_CALLS = 1_000
export const MAX_LOGS = 2_000
/** How much of a body is kept. The rest is only counted, and `isWhole` becomes false. */
export const MAX_BODY_BYTES = 256_000
/** How many rows a list brings without `max`. */
export const USUAL_ROWS = 200
export const MAX_SQL_ROWS = 500
export const SQL_MS = 3_000

/** A refusal. `message` is a sentence ready for a person to read. */
export interface Refusal {
  code: string
  message: string
}

export type Panel =
  | "rooms"
  | "people"
  | "content"
  | "frames"
  | "calls"
  | "logs"
  | "metrics"
  | "sql"
  | "chaos"

export interface Status {
  /** `cloud` is the live relay, read-only. */
  place: "local" | "cloud"
  /** The version of the package. */
  version: string
  /** The URL of the relay. */
  url: string
  mode: "none" | "embedded" | "api"
  /** Where the app's handler is, in `api`. */
  api: string | null
  /** Who answers for the agents: `example`, a URL or nobody. */
  agent: string | null
  /** The `.relay/` folder of this `start`. Null in the cloud. */
  folder: string | null
  /** When it started, in ms. */
  at: number
  /** What this source can answer. The screen hides the rest. */
  panels: Panel[]
}

/**
 * `hot`: in memory. `asleep`: only on disk, with its connections still open. `cold`: the room
 * deleted its copy, and only whoever keeps it has it.
 */
export type Heat = "hot" | "asleep" | "cold"

export interface RoomRow {
  /** Empty in a kept room whose name nobody knows. */
  room: string
  heat: Heat
  /** The connections open through the door. */
  connections: number
  blocks: { block: Block; lines: number; bytes: number }[]
  /** The room's disk. */
  bytes: number
  /** The disk of its archive, in `embedded`. */
  archiveBytes: number | null
  /** The last change on the disk, in ms. */
  at: number | null
}

/** A connection open through the door: a tab. */
export interface LineRow {
  /** The same as in `Line`, and what a network fault asks for. */
  id: string
  /** The path of the request, as it came. It can hold anything. */
  path: string
  room: string | null
  /** `user:ana`. */
  person: string | null
  name: string | null
  /** The id that the room gave it, the same as in `Here`. It comes with the first frame. */
  connection: string | null
  ticket: TicketView | null
  /** When it opened, in ms. */
  at: number
  isFrozen: boolean
  delay: Delay | null
  sent: Tally
  received: Tally
}

export interface Tally {
  frames: number
  /** On the network, with the header of each frame. */
  bytes: number
}

/** The ticket, without the signature. The times are in seconds, as in the JWT. */
export interface TicketView {
  header: Record<string, unknown>
  claims: Record<string, unknown>
}

export interface PersonRow extends Here {
  /** Their connection at the door. Null for an agent that the API shows, and in the cloud. */
  line: string | null
  ticket: TicketView | null
}

export interface BlockRow {
  block: Block
  loaded: boolean
  /** How many connections opened it. */
  members: number
  seq: number
  /** How far whoever keeps the rooms has confirmed. */
  acked: number
  /** In the doc, it also counts what the room has not saved yet. */
  pending: number
  /** How long the oldest entry without a confirmation has waited, in ms. */
  age: number
  attempts: number
  /** The delivery stopped for good, and waits for a person. */
  stopped: { at: number; detail: string } | null
  /** What the entries and the snapshot take in the room. */
  bytes: number
  /** Only for the doc. */
  doc?: {
    editor: number
    blocked: Blocked | null
    /** The last entry in the room's snapshot, and in the last one it sent to whoever keeps the rooms. */
    snapshot: { upto: number; sent: number }
  }
  /** Only for a conversation: answers in progress, and questions in the queue. */
  conversation?: { turns: number; waiting: number }
}

export interface RoomInfo {
  room: string
  mode: string | null
  /** The version of the Worker that the room runs. */
  version: string
  /** When it last woke, in ms. */
  bootedAt: number
  connections: number
  /** Closed already, but not gone yet. */
  lingering: number
  bytes: number
  blocks: BlockRow[]
}

/** A node of the doc, as Yjs has it. */
export type DocNode =
  | { tag: string; attrs: Record<string, unknown>; children: DocNode[] }
  | { text: string; marks: Record<string, unknown> }

export interface DocView {
  seq: number
  editor: number
  /** The Yjs state, in bytes. */
  bytes: number
  fields: { field: string; text: string; nodes: DocNode[] }[]
}

export interface ConversationView {
  seq: number
  messages: Message[]
  answering: Turn[]
  waiting: Waiting[]
}

/** What was kept of a body. */
export interface Body {
  /** The whole size, in bytes. */
  bytes: number
  /** False if it is over the limit: this is only the start. */
  isWhole: boolean
  content:
    | { is: "json"; value: unknown }
    | { is: "text"; text: string }
    /** In hexadecimal, only the start. */
    | { is: "bytes"; hex: string }
    /** Dropped from memory to make space for newer ones. */
    | { is: "gone" }
}

export interface FrameRow {
  /** Grows one by one, and also works as a cursor. */
  n: number
  at: number
  /** The `id` of the connection. */
  line: string
  room: string | null
  person: string | null
  name: string | null
  /** `sent` goes from the tab to the room. */
  way: "sent" | "received"
  /** The `t` of a JSON, `doc:edit` and the others of the doc, `ping`, `mark`, `ws:close`, `ws:lost` or `?`. */
  type: string
  /** What it means, in a sentence. It may quote what someone wrote. */
  about: string
  /** The content, decompressed. */
  bytes: number
  /** What went over the network. */
  wire: number
}

/** What is in a binary frame of the doc. */
export interface DocFrameView {
  t: "ask" | "all" | "edit" | "saved" | "open"
  n: number
  /** In an `open`, the version of the tab's editor. */
  editor?: number
  /** What the sender already has: for each clientID, up to which number. */
  vector?: { client: number; clock: number }[]
  /** What the edit brings. */
  update?: {
    /** The characters that go in, up to a limit. */
    text: string
    structs: { client: number; clock: number; length: number; what: string }[]
    /** How many characters and nodes it deletes. */
    deleted: number
  }
}

export interface FrameDetail extends FrameRow {
  body: Body
  /** Only in a binary frame of the doc. */
  doc?: DocFrameView
  /** In a `ws:close`. The name is the one in the contract, like `bad_ticket`. */
  close?: { code: number; reason: string; name: string | null }
  /** Why it could not be read. */
  flaw?: string
}

export interface CallRow {
  n: number
  at: number
  leg: "api" | "agent" | "nobody"
  /** `state`, `sync`, `snapshot` or `turn`. Empty for what is not in the contract. */
  route: string
  room: string | null
  /** The URL of the request, without the protocol. */
  address: string
  method: string
  /** Null while nobody answers, and when the call fails. */
  status: number | null
  /** Why no answer came, like `ECONNREFUSED`. */
  failure: string | null
  /** Until the answer started, in ms. */
  ms: number | null
  /** Until the answer ended. Null while it is coming. */
  totalMs: number | null
  sentBytes: number
  receivedBytes: number
  /** What someone provoked in it, in a sentence: a fault, or a stop to an agent's answer. */
  provoked: string | null
}

export interface CallDetail extends CallRow {
  sent: Body
  received: Body
}

export interface LogRow {
  n: number
  at: number
  /** `error`, `warn`, `info`, `log` or `debug`. */
  level: string
  /** The name of the event, in a structured log. */
  ev: string | null
  room: string | null
  message: string
  /** The other fields of the event. */
  fields: Record<string, unknown> | null
}

/** Everything measured under one name, added up. */
export interface MetricRow {
  of: string
  times: number
  /** The sum of what each one counted. */
  count: number
  /** The mean and the longest duration, in ms. */
  ms: { mean: number; most: number }
  /** The greatest age of what is not confirmed yet, in ms. */
  age: number
  outcomes: Record<string, number>
  /** The last one, in ms. */
  at: number
}

export interface TableRow {
  name: string
  columns: { name: string; type: string; isKey: boolean }[]
  rows: number
}

/** Which of the two files: the one of the room, or the one that keeps it in `embedded`. */
export type Shelf = "room" | "archive"

export interface SqlAsk {
  room: string
  of: Shelf
  /** A single `SELECT`. */
  query: string
}

export type Cell =
  | string
  | number
  | null
  | { is: "blob"; bytes: number; hex: string }
  | { is: "text"; chars: number; start: string }

export interface SqlAnswer {
  columns: string[]
  rows: Cell[][]
  /** There were more rows than the limit. */
  isCut: boolean
  ms: number
}

/** Each field narrows it down: with none, it is all of them. `line` alone is already one tab. */
export interface LineTarget {
  line?: string
  room?: string
  /** `user:ana`, or only `ana`. */
  person?: string
}

export type ApiRoute = "state" | "sync" | "snapshot" | "turn" | "*"

/**
 * What to provoke, with every time in ms. Without `for`, a fault that lasts stays until it is
 * cleared. With it, one that happens at once repeats until the end.
 */
export type ChaosAsk = { for?: number } & (
  | { do: "hibernate"; room: string }
  /** Restarts the room. */
  | { do: "crash"; room: string }
  /** Deletes the room's copy, and loads it again from whoever keeps the rooms. */
  | { do: "cool"; room: string }
  /** `immediate` restarts `workerd`. Without it, every room only hibernates. */
  | { do: "deploy"; immediate: boolean }
  /** The next one of the room. `ms` is how late it fires. */
  | { do: "alarm"; room: string; how: "lose" | "delay" | "hurry"; ms?: number }
  /** With a time limit, the person cannot come back through another connection either. */
  | ({ do: "cut" } & LineTarget)
  | ({ do: "freeze" } & LineTarget)
  | ({ do: "latency"; ms: number; jitter?: number } & LineTarget)
  /** `lost`: the API receives and saves, and its answer does not come back. `times` ends it after that many. */
  | {
      do: "api"
      route: ApiRoute
      how: "status" | "slow" | "lost"
      status?: number
      ms?: number
      times?: number
    }
  /** Clears one fault, or all of them. */
  | { do: "clear"; fault?: string }
)

/** A fault that is on. */
export interface Fault {
  id: string
  do: ChaosAsk["do"]
  /** What it does, in a sentence. */
  about: string
  room?: string
  line?: string
  route?: ApiRoute
  /** Until when, in ms. Null if it stays until someone clears it. */
  until: number | null
}

export interface ChaosDone {
  /** What happened, in a sentence. */
  said: string
  /** Every fault that is on now. */
  faults: Fault[]
}

/** What `src/chaos/index.ts` gives, and the route and the command call. */
export interface Chaos {
  /** Checks the request, which comes from outside. Throws a `Problem` with the sentence if it is invalid. */
  provoke(asked: Record<string, unknown>): Promise<ChaosDone>
  faults(): Fault[]
  /** Tells about each fault that starts or ends. Returns how to stop. */
  changed(listener: () => void): () => void
}

export interface Rows<T> {
  /** Oldest first: the last `max` that pass the filter. */
  rows: T[]
  /** There are older ones still kept: ask with `before` set to the `n` of the first. */
  hasMore: boolean
}

/** In the query of the URL. What is missing does not filter. */
export interface RowsAsk {
  room?: string
  before?: number
  max?: number
}

export interface FramesAsk extends RowsAsk {
  type?: string
  person?: string
  line?: string
}

export interface CallsAsk extends RowsAsk {
  route?: string
}

export interface LogsAsk extends RowsAsk {
  level?: string
}

/** Each route, relative to `API`. Rooms and conversations go in the path with `encodeURIComponent`. */
export interface Routes {
  "GET /status": { answer: Status }
  /** With `hasMore`, these are the most recently active rooms, and there are others. Only in the cloud. */
  "GET /rooms": { answer: { rooms: RoomRow[]; hasMore: boolean } }
  "GET /lines": { answer: { lines: LineRow[] } }
  /** This one and the next three wake the room. */
  "GET /rooms/:room/info": { answer: RoomInfo }
  "GET /rooms/:room/people": { answer: { people: PersonRow[] } }
  "GET /rooms/:room/doc": { answer: DocView }
  "GET /rooms/:room/conversations/:conversation": { answer: ConversationView }
  /** Only in `embedded`. */
  "GET /rooms/:room/conversations/:conversation/history": {
    query: { before?: number; max?: number }
    answer: { messages: Message[] }
  }
  "GET /rooms/:room/tables": {
    query: { of: Shelf }
    answer: { tables: TableRow[] }
  }
  "GET /frames": { query: FramesAsk; answer: Rows<FrameRow> }
  "GET /frames/:n": { answer: FrameDetail }
  "GET /calls": { query: CallsAsk; answer: Rows<CallRow> }
  "GET /calls/:n": { answer: CallDetail }
  "GET /logs": { query: LogsAsk; answer: Rows<LogRow> }
  "GET /metrics": { answer: { metrics: MetricRow[] } }
  "POST /sql": { body: SqlAsk; answer: SqlAnswer }
  "GET /faults": { answer: { faults: Fault[] } }
  "POST /chaos": { body: ChaosAsk; answer: ChaosDone }
}

export type Route = keyof Routes

/** Comes in batches. A burst only brings its last frames: a gap in `n` means to ask for the list. */
export type LiveMessage =
  /** The first one. It comes again to a screen that read too late and missed something: ask for everything again. */
  | { t: "hello"; status: Status; lines: LineRow[]; faults: Fault[] }
  | { t: "frames"; rows: FrameRow[] }
  /** A call comes again with the same `n` when the answer starts, and when it ends. */
  | { t: "calls"; rows: CallRow[] }
  | { t: "logs"; rows: LogRow[] }
  /** Every open connection, when one opens, closes or changes. */
  | { t: "lines"; lines: LineRow[] }
  /** A room may have changed: ask for the list again, if it is on the screen. */
  | { t: "rooms" }
  | { t: "faults"; faults: Fault[] }

type Answer<R extends Route> = Promise<Routes[R]["answer"]>

/**
 * Where the screen reads from. The computer answers everything. The cloud leaves out what it does
 * not know, and that route answers 404 with `not_here`.
 */
export interface Source {
  status(): Answer<"GET /status">
  rooms?(): Answer<"GET /rooms">
  lines?(): Answer<"GET /lines">
  info?(room: string): Answer<"GET /rooms/:room/info">
  people?(room: string): Answer<"GET /rooms/:room/people">
  doc?(room: string): Answer<"GET /rooms/:room/doc">
  conversation?(
    room: string,
    conversation: string,
  ): Answer<"GET /rooms/:room/conversations/:conversation">
  history?(
    room: string,
    conversation: string,
    ask: { before?: number; max?: number },
  ): Answer<"GET /rooms/:room/conversations/:conversation/history">
  tables?(room: string, of: Shelf): Answer<"GET /rooms/:room/tables">
  frames?(ask: FramesAsk): Answer<"GET /frames">
  frame?(n: number): Answer<"GET /frames/:n">
  calls?(ask: CallsAsk): Answer<"GET /calls">
  call?(n: number): Answer<"GET /calls/:n">
  logs?(ask: LogsAsk): Answer<"GET /logs">
  metrics?(): Answer<"GET /metrics">
  sql?(ask: SqlAsk): Answer<"POST /sql">
  chaos?: Chaos
  /** Sends each live message to the listener. Returns how to stop. */
  live?(hear: (message: LiveMessage) => void): () => void
  close?(): Promise<void>
}

/** What `src/inspect/cloud/index.ts` receives in `openCloud(ask): Promise<Source>`. */
export interface CloudAsk {
  /** The folder where the command runs, with `netuno-relay.json` in it. */
  root: string
  env: Record<string, string | undefined>
  /** `--content`: reads the content with the internal secret, and wakes the room. */
  content: boolean
  /** Says something in the terminal. */
  say(line: string): void
}
