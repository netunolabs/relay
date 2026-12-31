import type { LogEntry, SyncBatch } from "@netunolabs/relay-contract"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { Relay, type RelayHandlers } from "../src/index.ts"
import { CALLBACK_SECRET, KEY, ROOM, SECRET } from "./fake-relay.ts"

const HOST = "https://api.test"

export const relay = new Relay({
  ...{ url: "https://relay.test", key: KEY.privateJwk },
  ...{ secret: SECRET, callbackSecret: CALLBACK_SECRET },
})

/** An app that keeps nothing, with whatever the test changes. */
export const app = (change: Partial<RelayHandlers> = {}): RelayHandlers => ({
  state: () => null,
  sync: ({ to }) => ({ outcome: "stored", last: to }),
  ...change,
})

export interface Sent {
  method?: string
  body?: string
  /** The body that goes, when it is not the one that was signed. */
  sent?: string
  secret?: string
  headers?: Record<string, string>
  signal?: AbortSignal
  /** Where the app mounted the handler. */
  prefix?: string
}

/** A request as the room makes it. */
export async function asRoom(path: string, options: Sent = {}) {
  const { body, secret = CALLBACK_SECRET, signal } = options
  const { prefix = "/internal/relay" } = options
  const { method = body === undefined ? "GET" : "POST", sent = body } = options
  const url = `${HOST}${prefix}/${path}`
  const signed = await signedHeaders(secret, method, url, body)
  return new Request(url, {
    ...{ method, headers: { ...signed, ...options.headers } },
    ...(sent === undefined ? {} : { body: sent }),
    ...(signal ? { signal } : {}),
  })
}

export const statePath = (block: string | null, room = ROOM) => {
  const query = block === null ? "" : `?block=${encodeURIComponent(block)}`
  return `rooms/${encodeURIComponent(room)}/state${query}`
}

export const line = (seq: number): LogEntry => ({
  ...{ seq, kind: "update", actor: "user:ana", by: null },
  ...{ at: 1_800_000_000_000 + seq, binds: null, data: "AAA=" },
})

export const batch = (...entries: LogEntry[]): SyncBatch => ({
  ...{ room: ROOM, block: "doc", entries },
  ...{ from: entries[0]?.seq ?? 0, to: entries.at(-1)?.seq ?? 0 },
})

/** The status and the body of an answer. */
export async function answerOf(res: Promise<Response>) {
  const { status, body } = await res.then(async (r) => ({
    ...{ status: r.status, body: (await r.json()) as unknown },
  }))
  return [status, body]
}
