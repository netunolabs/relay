import type {
  CallDetail,
  CallRow,
  ChaosDone,
  ConversationView,
  DocView,
  Fault,
  FrameDetail,
  FrameRow,
  LineRow,
  LiveMessage,
  LogRow,
  MetricRow,
  PersonRow,
  RoomInfo,
  RoomRow,
  SqlAnswer,
  Status,
  TableRow,
} from "./protocol.ts"

const AT = 1_767_000_000_000

const ticket = {
  header: { alg: "Ed25519", typ: "realtime-ticket+jwt", kid: "local" },
  claims: {
    ...{ jti: "4c1d", sub: "user:ana", name: "Ana", room: "room" },
    ...{ level: "write", aud: "http://127.0.0.1:8790" },
    ...{ iat: AT / 1_000, exp: AT / 1_000 + 60 },
  },
}

export const status: Status = {
  ...{ place: "local", version: "0.1.0", url: "http://127.0.0.1:8790" },
  ...{ mode: "embedded", api: null, agent: "example", at: AT },
  folder: "/Users/ana/app/.relay",
  panels: [
    ...(["rooms", "people", "content", "frames"] as const),
    ...(["calls", "logs", "metrics", "sql", "chaos"] as const),
  ],
}

export const rooms: RoomRow[] = [
  {
    ...{ room: "room", heat: "hot", connections: 2 },
    blocks: [
      { block: "doc", lines: 12, bytes: 840 },
      { block: "conversation:chat", lines: 4, bytes: 1_210 },
    ],
    ...{ bytes: 118_784, archiveBytes: 61_440, at: AT + 9_000 },
  },
  {
    ...{ room: "empty", heat: "cold", connections: 0 },
    ...{ blocks: [], bytes: 4_096, archiveBytes: 24_576, at: AT - 90_000 },
  },
]

export const lines: LineRow[] = [
  {
    ...{ id: "c1", path: "/rooms/room?doc=BQAAAAEAAQA", room: "room" },
    ...{ person: "user:ana", name: "Ana", connection: "9f3e21aa", ticket },
    ...{ at: AT, isFrozen: false, delay: null },
    ...{
      sent: { frames: 9, bytes: 512 },
      received: { frames: 14, bytes: 3_020 },
    },
  },
]

export const people: PersonRow[] = [
  {
    ...{ id: "9f3e21aa", actor: "user:ana", name: "Ana", level: "write" },
    ...{ state: { color: "blue" }, kit: null, line: "c1", ticket },
  },
  {
    ...{ id: "77aa01bc", actor: "agent:echo", by: "user:ana", name: "Echo" },
    ...{ level: "write", state: null, kit: { cursor: null, typing: "chat" } },
    ...{ line: null, ticket: null },
  },
]

export const info: RoomInfo = {
  ...{ room: "room", mode: "embedded", version: "0.1.0", bootedAt: AT },
  ...{ connections: 2, lingering: 0, bytes: 118_784 },
  blocks: [
    {
      ...{ block: "doc", loaded: true, members: 2, seq: 12, acked: 10 },
      ...{ pending: 2, age: 640, attempts: 0, stopped: null, bytes: 840 },
      doc: { editor: 1, blocked: null, snapshot: { upto: 8, sent: 8 } },
    },
    {
      ...{
        block: "conversation:chat",
        loaded: true,
        members: 1,
        seq: 4,
        acked: 4,
      },
      ...{ pending: 0, age: 0, attempts: 3, bytes: 1_210 },
      stopped: { at: AT, detail: "diverged at 3" },
      conversation: { turns: 1, waiting: 0 },
    },
  ],
}

export const doc: DocView = {
  ...{ seq: 12, editor: 1, bytes: 412 },
  fields: [
    {
      ...{ field: "default", text: "Hello, world" },
      nodes: [
        {
          ...{ tag: "paragraph", attrs: { align: "left" } },
          children: [
            { text: "Hello, ", marks: {} },
            { text: "world", marks: { bold: {} } },
          ],
        },
      ],
    },
  ],
}

export const conversation: ConversationView = {
  seq: 4,
  messages: [
    {
      ...{ id: "m1", seq: 3, actor: "user:ana", by: null, at: AT },
      ...{ parts: [{ type: "text", text: "hi" }], status: "done" },
      to: ["agent:echo"],
    },
  ],
  answering: [
    {
      ...{ id: "turn.1", agent: "agent:echo", by: "user:ana", replyTo: "m1" },
      ...{ at: AT + 40, v: 2, parts: [{ type: "text", text: "You " }] },
    },
  ],
  waiting: [{ id: "m2", agent: "agent:echo", by: "user:ana" }],
}

const from = {
  ...{ line: "c1", room: "room", person: "user:ana", name: "Ana" },
}

export const frames: FrameRow[] = [
  {
    ...{ n: 1, at: AT + 3, ...from, way: "received", type: "init" },
    ...{ about: "entered: 1 person is here", bytes: 214, wire: 218 },
  },
  {
    ...{ n: 2, at: AT + 90, ...from, way: "sent", type: "doc:edit" },
    ...{ about: 'edit 4: writes "world"', bytes: 61, wire: 67 },
  },
  {
    ...{ n: 3, at: AT + 120, ...from, way: "received", type: "?" },
    ...{ about: "could not be read", bytes: 12, wire: 14 },
  },
]

export const frame: FrameDetail = {
  ...(frames[1] as FrameRow),
  body: { bytes: 61, isWhole: true, content: { is: "bytes", hex: "0300" } },
  doc: {
    ...{ t: "edit", n: 4 },
    update: {
      text: "world",
      structs: [{ client: 77, clock: 12, length: 5, what: "characters" }],
      deleted: 0,
    },
  },
}

export const calls: CallRow[] = [
  {
    ...{ n: 1, at: AT + 2_000, leg: "api", route: "sync", room: "room" },
    address: "localhost:3000/internal/relay/rooms/room/sync",
    ...{ method: "POST", status: 200, failure: null, ms: 4, totalMs: 5 },
    ...{ sentBytes: 402, receivedBytes: 31, provoked: null },
  },
  {
    ...{ n: 2, at: AT + 4_000, leg: "api", route: "sync", room: "room" },
    address: "localhost:3000/internal/relay/rooms/room/sync",
    ...{ method: "POST", status: 503, failure: null, ms: 0, totalMs: 0 },
    ...{ sentBytes: 402, receivedBytes: 0, provoked: "answered 503" },
  },
]

export const call: CallDetail = {
  ...(calls[0] as CallRow),
  sent: {
    ...{ bytes: 402, isWhole: true },
    content: { is: "json", value: { room: "room", block: "doc", from: 1 } },
  },
  received: {
    ...{ bytes: 31, isWhole: true },
    content: { is: "json", value: { outcome: "stored", last: 12 } },
  },
}

export const logs: LogRow[] = [
  {
    ...{ n: 1, at: AT + 5_000, level: "warn", ev: "outbox-retry" },
    ...{ room: "room", fields: { block: "doc", reason: "status 503" } },
    message: '{"ev":"outbox-retry","room":"room"}',
  },
]

export const metrics: MetricRow[] = [
  {
    ...{ of: "admit", times: 3, count: 4, ms: { mean: 0, most: 0 }, age: 0 },
    ...{ outcomes: { open: 2, expired: 1 }, at: AT + 80 },
  },
  {
    ...{ of: "sync", times: 9, count: 31, ms: { mean: 6, most: 40 } },
    ...{ age: 2_100, outcomes: { stored: 8, "503": 1 }, at: AT + 9_000 },
  },
]

export const tables: TableRow[] = [
  {
    ...{ name: "log", rows: 16 },
    columns: [
      { name: "id", type: "INTEGER", isKey: true },
      { name: "kind", type: "TEXT", isKey: false },
      { name: "data", type: "BLOB", isKey: false },
    ],
  },
]

export const sql: SqlAnswer = {
  columns: ["id", "kind", "data"],
  rows: [[4_294_967_297, "update", { is: "blob", bytes: 61, hex: "0101" }]],
  ...{ isCut: false, ms: 1 },
}

export const faults: Fault[] = [
  {
    ...{ id: "f1", do: "api", route: "sync", until: AT + 10_000 },
    about: "sync answers 503",
  },
]

export const chaos: ChaosDone = { said: "the room hibernated", faults }

export const live: LiveMessage[] = [
  { t: "hello", status, lines, faults },
  { t: "frames", rows: frames },
  { t: "calls", rows: calls },
  { t: "logs", rows: logs },
  { t: "lines", lines },
  { t: "rooms" },
  { t: "faults", faults },
]
