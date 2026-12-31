import { act, cleanup, configure, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, vi } from "vitest"

import * as samples from "../../cli/src/inspect/examples.ts"
import { api } from "../src/api/client.ts"
import type { FrameRow, Status } from "../src/api/protocol.ts"
import { App } from "../src/app.tsx"
import { SessionContext } from "../src/state/react.ts"
import { Session } from "../src/state/session.ts"
import { sockets } from "./fake-socket.ts"

/** How tall the list is: jsdom computes no height. */
const HEIGHT_PX = 600

configure({ asyncUtilTimeout: 10_000 })

const watchers = new Set<() => void>()

class Observer {
  constructor(onChange: () => void) {
    watchers.add(onChange)
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", Observer)
  vi.stubGlobal("IntersectionObserver", Observer)
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(HEIGHT_PX)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  watchers.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, "", "/_inspect")
})

/** From here on, the timers of the screen wait for `passes`. */
export const stopTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })

export const passes = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** Changes the height of the list, as a detail that opens below it does. */
export const resizeTo = (height: number) =>
  act(async () => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height)
    for (const watcher of watchers) watcher()
  })

export const frameAt = (n: number, change: Partial<FrameRow> = {}) => ({
  ...{ n, at: 1_767_000_000_000 + n, line: "c1", room: "room" },
  ...{ person: "user:ana", name: "Ana", way: "sent" as const, type: "here" },
  ...{ about: `frame ${n}`, bytes: 10, wire: 16, ...change },
})

export const framesUpTo = (last: number, from = 1) =>
  Array.from({ length: last - from + 1 }, (_, i) => frameAt(from + i))

/** A function answers by what the request has in its query. */
type Answers = Record<string, unknown>

const page = (rows: unknown[]) => ({ rows, hasMore: false })

const usual: Answers = {
  "GET /rooms": { rooms: samples.rooms, hasMore: false },
  "GET /frames": page(samples.frames),
  "GET /calls": page(samples.calls),
  "GET /logs": page(samples.logs),
  "GET /metrics": { metrics: samples.metrics },
  "GET /rooms/room/people": { people: samples.people },
  "GET /rooms/room/info": samples.info,
  "GET /rooms/room/doc": samples.doc,
  "GET /rooms/room/conversations/conversation:chat": samples.conversation,
  "GET /rooms/room/conversations/chat": samples.conversation,
  "GET /rooms/room/tables": { tables: samples.tables },
  "POST /sql": samples.sql,
  "POST /chaos": samples.chaos,
}

export interface Asked {
  route: string
  /** The query of the request, such as `?max=1000`. */
  search: string
  headers: Headers
  body: unknown
}

export interface StageOptions {
  /** The query of the URL where the screen opens. */
  at?: string
  status?: Partial<Status>
  answers?: Answers
}

/** The whole screen, with a fake server on the other side. */
export async function stage({ at = "", status, answers }: StageOptions = {}) {
  window.history.replaceState(null, "", `/_inspect${at}`)
  window.dispatchEvent(new PopStateEvent("popstate"))
  const asked: Asked[] = []
  const said: Answers = {
    ...{ ...usual, ...answers },
    "GET /status": { ...samples.status, ...status },
  }
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, "http://127.0.0.1:8790")
    const name = decodeURIComponent(url.pathname).slice("/_inspect/api".length)
    const route = `${init.method ?? "GET"} ${name}`
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const headers = new Headers(init.headers)
    asked.push({ route, search: url.search, headers, body })
    const answer = said[route]
    if (typeof answer === "function")
      return Response.json(answer(url.searchParams))
    if (answer) return Response.json(answer)
    const refusal = {
      code: "not_here",
      message: "this cannot be seen from here",
    }
    return Response.json(refusal, { status: 404 })
  })
  const wires = sockets()
  const session = new Session({ api, open: wires.open })
  render(
    <SessionContext.Provider value={session}>
      <App />
    </SessionContext.Provider>,
  )
  await act(async () => {
    await session.start()
    const { lines, faults } = samples
    const hello = { ...samples.status, ...status }
    if (wires.all.length)
      wires.last().say({ t: "hello", status: hello, lines, faults })
  })
  // The first reads are answered in sequence, each on its own tick.
  await act(() => new Promise((done) => setTimeout(done, 20)))
  const hear = (...message: Parameters<ReturnType<typeof wires.last>["say"]>) =>
    act(async () => wires.last().say(...message))
  const routes = () => asked.map(({ route }) => route)
  /** The `start` from before went down, and another one answers in its place. */
  const restart = () => {
    const hello = { ...samples.status, ...status, at: samples.status.at + 1 }
    return hear({ t: "hello", status: hello, lines: [], faults: [] })
  }
  return { asked, said, routes, wires, session, hear, restart, screen }
}
