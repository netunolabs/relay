import {
  ACT_HEADER,
  API,
  type ChaosAsk,
  type Refusal,
  type Routes,
  type Shelf,
  type SqlAsk,
} from "./protocol.ts"

/** Why `start` did not answer a request. The message is already a sentence. */
export class Refused extends Error {
  readonly code: string

  constructor({ code, message }: Refusal) {
    super(message)
    this.name = "Refused"
    this.code = code
  }
}

export const refusedOf = (e: unknown): Refused =>
  e instanceof Refused
    ? e
    : new Refused({ code: "unexpected", message: `The screen failed: ${e}` })

const isRefusal = (v: unknown): v is Refusal =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as Refusal).code === "string" &&
  typeof (v as Refusal).message === "string"

async function read<T>(path: string, init: RequestInit): Promise<T> {
  let answer: Response
  try {
    answer = await fetch(`${API}${path}`, init)
  } catch (e) {
    if (init.signal?.aborted) throw e
    throw new Refused({
      code: "offline",
      message: "The local relay did not answer.",
    })
  }
  const body: unknown = await answer.json().catch(() => null)
  if (answer.ok && body !== null) return body as T
  if (isRefusal(body)) throw new Refused(body)
  throw new Refused({
    code: "unexpected",
    message: `Unexpected answer (status ${answer.status}).`,
  })
}

type Query = Record<string, string | number | null | undefined>

function searchOf(query: Query): string {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(query))
    if (value !== null && value !== undefined) search.set(name, String(value))
  return search.size ? `?${search}` : ""
}

const get = <T>(path: string, signal?: AbortSignal, query: Query = {}) =>
  read<T>(`${path}${searchOf(query)}`, signal ? { signal } : {})

const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  read<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json", [ACT_HEADER]: "1" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  })

type Answer<R extends keyof Routes> = Routes[R]["answer"]

const roomPath = (room: string) => `/rooms/${encodeURIComponent(room)}`
const conversationPath = (room: string, conversation: string) =>
  `${roomPath(room)}/conversations/${encodeURIComponent(conversation)}`

export interface PageAsk {
  before?: number
  max: number
}

export const api = {
  status: (signal?: AbortSignal) =>
    get<Answer<"GET /status">>("/status", signal),
  rooms: () => get<Answer<"GET /rooms">>("/rooms"),
  info: (room: string, signal?: AbortSignal) =>
    get<Answer<"GET /rooms/:room/info">>(`${roomPath(room)}/info`, signal),
  people: (room: string, signal?: AbortSignal) =>
    get<Answer<"GET /rooms/:room/people">>(`${roomPath(room)}/people`, signal),
  doc: (room: string, signal?: AbortSignal) =>
    get<Answer<"GET /rooms/:room/doc">>(`${roomPath(room)}/doc`, signal),
  conversation: (room: string, conversation: string, signal?: AbortSignal) =>
    get<Answer<"GET /rooms/:room/conversations/:conversation">>(
      conversationPath(room, conversation),
      signal,
    ),
  history: (room: string, conversation: string, before: number) =>
    get<Answer<"GET /rooms/:room/conversations/:conversation/history">>(
      `${conversationPath(room, conversation)}/history`,
      undefined,
      { before },
    ),
  tables: (room: string, of: Shelf, signal?: AbortSignal) =>
    get<Answer<"GET /rooms/:room/tables">>(`${roomPath(room)}/tables`, signal, {
      of,
    }),
  sql: (ask: SqlAsk, signal?: AbortSignal) =>
    post<Answer<"POST /sql">>("/sql", ask, signal),
  frames: (ask: PageAsk) =>
    get<Answer<"GET /frames">>("/frames", undefined, { ...ask }),
  frame: (n: number, signal?: AbortSignal) =>
    get<Answer<"GET /frames/:n">>(`/frames/${n}`, signal),
  calls: (ask: PageAsk & { room: string | null }) =>
    get<Answer<"GET /calls">>("/calls", undefined, { ...ask }),
  call: (n: number, signal?: AbortSignal) =>
    get<Answer<"GET /calls/:n">>(`/calls/${n}`, signal),
  logs: (ask: PageAsk) =>
    get<Answer<"GET /logs">>("/logs", undefined, { ...ask }),
  metrics: (signal?: AbortSignal) =>
    get<Answer<"GET /metrics">>("/metrics", signal),
  chaos: (ask: ChaosAsk) => post<Answer<"POST /chaos">>("/chaos", ask),
}

export type Api = typeof api
