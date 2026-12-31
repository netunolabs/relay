import type { Route, Routes, Source } from "../protocol.ts"
import { notFound } from "../refused.ts"
import {
  conversationOf,
  numberOf,
  pageIn,
  roomOf,
  shelfOf,
  sqlOf,
  wordsIn,
} from "./ask.ts"

export interface Asked {
  /** The parts of the path that change, decoded. */
  params: Record<string, string>
  query: URLSearchParams
  /** Empty in a `GET`. */
  body: Record<string, unknown>
}

type Answer<R extends Route> = Promise<Routes[R]["answer"]> | undefined
type Table = {
  [R in Route]: (source: Source, asked: Asked) => Answer<R>
}

/** Each route, and what it asks the source. With no answer, this source does not know about it. */
const TABLE: Table = {
  "GET /status": (source) => source.status(),
  "GET /rooms": (source) => source.rooms?.(),
  "GET /lines": (source) => source.lines?.(),
  "GET /rooms/:room/info": (source, { params }) =>
    source.info?.(roomOf(params.room)),
  "GET /rooms/:room/people": (source, { params }) =>
    source.people?.(roomOf(params.room)),
  "GET /rooms/:room/doc": (source, { params }) =>
    source.doc?.(roomOf(params.room)),
  "GET /rooms/:room/conversations/:conversation": (
    source,
    { params: { room, conversation } },
  ) => source.conversation?.(roomOf(room), conversationOf(conversation)),
  "GET /rooms/:room/conversations/:conversation/history": (
    source,
    { params, query },
  ) =>
    source.history?.(
      roomOf(params.room),
      conversationOf(params.conversation),
      pageIn(query),
    ),
  "GET /rooms/:room/tables": (source, { params, query }) =>
    source.tables?.(roomOf(params.room), shelfOf(query.get("of"))),
  "GET /frames": (source, { query }) =>
    source.frames?.({
      ...pageIn(query),
      ...wordsIn(query, ["room", "type", "person", "line"]),
    }),
  "GET /frames/:n": (source, { params }) => source.frame?.(numberOf(params.n)),
  "GET /calls": (source, { query }) =>
    source.calls?.({ ...pageIn(query), ...wordsIn(query, ["room", "route"]) }),
  "GET /calls/:n": (source, { params }) => source.call?.(numberOf(params.n)),
  "GET /logs": (source, { query }) =>
    source.logs?.({ ...pageIn(query), ...wordsIn(query, ["room", "level"]) }),
  "GET /metrics": (source) => source.metrics?.(),
  "POST /sql": (source, { body }) => source.sql?.(sqlOf(body)),
  "GET /faults": async (source) => ({ faults: source.chaos?.faults() ?? [] }),
  "POST /chaos": (source, { body }) => source.chaos?.provoke(body),
}

interface Entry {
  method: string
  parts: string[]
  run: (source: Source, asked: Asked) => Promise<unknown> | undefined
}

const ENTRIES: Entry[] = Object.entries(TABLE).map(([route, run]) => {
  const [method = "", path = ""] = route.split(" ")
  return { method, parts: path.split("/").slice(1), run }
})

function partsOf(path: string): string[] {
  try {
    return path.split("/").slice(1).map(decodeURIComponent)
  } catch {
    return []
  }
}

/** What changes in the path, if it is the one of this route. */
function match(parts: string[], asked: string[]) {
  if (parts.length !== asked.length) return null
  const params: Record<string, string> = {}
  for (const [i, part] of parts.entries()) {
    const said = asked[i] ?? ""
    if (part.startsWith(":")) params[part.slice(1)] = said
    else if (part !== said) return null
  }
  return params
}

export interface Found {
  params: Record<string, string>
  /** The method it accepts. */
  method: string
  run: Entry["run"]
}

/** Finds the route of a path relative to `API`. */
export function routeOf(path: string): Found {
  const asked = partsOf(path)
  for (const { method, parts, run } of ENTRIES) {
    const params = match(parts, asked)
    if (params) return { params, method, run }
  }
  throw notFound("this route does not exist")
}
