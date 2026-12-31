import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import type {
  LogEntry,
  SnapshotCall,
  SyncBatch,
} from "@netunolabs/relay-contract"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { describe, expect, onTestFinished, test, vi } from "vitest"
import type { RelayHandlers } from "../src/index.ts"
import { memoryStore } from "../src/memory.ts"
import type { RelayStore } from "../src/store.ts"
import { type CheckOptions, checkApi } from "../src/testing/index.ts"
import { CALLBACK_SECRET } from "./fake-relay.ts"
import { STORES } from "./store.ts"
import { ABOUT, optionsOf, rulesOf, testAgent, wholeApi } from "./test-agent.ts"

const ALL = [
  ...["signature", "version", "blank", "stored", "repeated", "gap"],
  ...["diverged", "gone", "snapshot", "snapshot-ahead", "snapshot-late"],
  ...["clients", "ids", "large", "too-big"],
  ...["turn-first-line", "turn-end", "turn-repeated", "turn-after"],
  "turn-cut",
]

describe.each(STORES)("an API with %s", (_name, open) => {
  test("meets every rule", async () => {
    const store = await open()
    const { deleteRoom } = store
    const { app, about } = wholeApi(store)
    const options = optionsOf(app, { deleteRoom, turn: about })
    const results = await checkApi(options)
    expect(results.filter(({ outcome }) => outcome !== "ok")).toEqual([])
    expect(results.map(({ name }) => name)).toEqual(ALL)
  }, 30_000)
})

type Broken = (store: RelayStore) => {
  app?: Partial<RelayHandlers>
  options?: Partial<CheckOptions>
}

const stateWith =
  (change: (state: { entries: LogEntry[] }) => object): Broken =>
  (store) => ({
    app: {
      state: async (ask) => {
        const state = await store.state(ask)
        return state && { ...state, ...change(state) }
      },
    },
  })

/** An API that keeps the last snapshot that arrives, whichever it is. */
const lastDrawn: Broken = (store) => {
  const drawn = new Map<string, SnapshotCall>()
  return {
    app: {
      snapshot: async (call) => {
        const answer = await store.snapshot(call)
        if (answer) drawn.set(call.room, call)
        return answer
      },
      state: async (ask) => {
        const state = await store.state(ask)
        const { upto, data, editor } = drawn.get(ask.room) ?? {}
        if (!state?.snapshot || upto === undefined) return state
        return { ...state, snapshot: { upto, data, editor } } as typeof state
      },
    },
  }
}

/** An API whose database refuses one of these entries. */
const choking =
  (isBad: (entry: LogEntry) => boolean): Broken =>
  (store) => ({
    app: {
      sync: async (batch) => {
        if (batch.entries.some(isBad)) throw new Error("violates check")
        return store.sync(batch)
      },
    },
  })

/** An API that saves each batch in its own way. */
const storing =
  (change: (batch: SyncBatch) => SyncBatch): Broken =>
  (store) => ({ app: { sync: (batch) => store.sync(change(batch)) } })

/** An API that saves a batch without looking at the equal one that it is still saving. */
const slowly: Broken = (store) => {
  const saving = new Map<string, () => void>()
  const sync: RelayStore["sync"] = async (batch) => {
    // The check sends only these ones twice at once: the first waits for the second, however late.
    if (batch.to !== 8) return store.sync(batch)
    const saved = saving.get(batch.block)
    if (saved) {
      saved()
      throw new Error("duplicate key value")
    }
    await new Promise<void>((done) => saving.set(batch.block, done))
    return store.sync(batch)
  }
  return { app: { sync } }
}

/** The same API, with something between the network and it. */
const behind =
  (
    through: (request: Request, body: string) => Promise<Response | Request>,
  ): Broken =>
  (store) => {
    const { fetch = globalThis.fetch } = optionsOf(store)
    return {
      options: {
        fetch: async (request) => {
          const body = await request.clone().text()
          const next = await through(request, body)
          return next instanceof Response ? next : fetch(next)
        },
      },
    }
  }

const signed = async ({ method, url }: Request, body: string) => {
  const isRead = method === "GET"
  const headers = await signedHeaders(
    ...([CALLBACK_SECRET, method, url] as const),
    isRead ? undefined : body,
  )
  return new Request(url, { method, headers, ...(isRead ? {} : { body }) })
}

const refusing = (status: number, code: string) =>
  Response.json({ code }, { status })

const BROKEN: [string, Broken, string[]][] = [
  [
    "does not check the signature",
    behind((request, body) => signed(request, body)),
    ["signature", "version"],
  ],
  [
    "leaves the route of the agent open to anyone",
    (store) =>
      behind(async (request, body) =>
        request.url.endsWith("/turn") ? signed(request, body) : request,
      )({ ...store, ...{ turn: testAgent().turn } }),
    ["signature", "version"],
  ],
  [
    "does not look at the protocol version",
    behind((request, body) =>
      request.headers.get("x-realtime-protocol") === "realtime.v0"
        ? signed(request, body)
        : Promise.resolve(request),
    ),
    ["version"],
  ],
  [
    "says that a room was deleted to whoever it does not know",
    behind(async (request) => {
      const from = request.headers.get("x-realtime-protocol")
      return from === "realtime.v1" ? request : refusing(404, "not_found")
    }),
    ["signature", "version"],
  ],
  [
    "puts the code of a deleted room where the relay does not read it",
    (store) => {
      const { fetch = globalThis.fetch } = optionsOf(store)
      return {
        options: {
          fetch: async (request) => {
            const answer = await fetch(request)
            if (answer.status !== 404) return answer
            return Response.json({ error: await answer.json() }, answer)
          },
        },
      }
    },
    ["gone"],
  ],
  [
    "answers 404 to what nobody used",
    (store) => ({
      app: {
        state: async (ask) => {
          const state = await store.state(ask)
          return state?.last ? state : null
        },
      },
    }),
    ["signature", "blank", "too-big"],
  ],
  [
    "loses who called the agent",
    stateWith(({ entries }) => ({
      entries: entries.map((entry) => ({ ...entry, by: null })),
    })),
    ["stored", "repeated", "gap", "diverged"],
  ],
  [
    "requires a clientID in every entry of the doc",
    choking(({ kind, binds }) => kind === "update" && !binds),
    ["stored"],
  ],
  [
    "does not know the entry with the editor version",
    choking(({ kind }) => kind === "editor"),
    ["stored"],
  ],
  [
    "accepts only entries from people and agents",
    choking(({ actor }) => !/^(user|agent):/.test(actor)),
    ["stored"],
  ],
  [
    "keeps only the first clientID of each entry",
    storing(({ entries, ...batch }) => ({
      ...batch,
      entries: entries.map(({ binds, ...entry }) => ({
        ...{ ...entry, binds: binds?.slice(0, 1) ?? null },
      })),
    })),
    ["stored"],
  ],
  [
    "compares only the first repeated entry",
    (store) => ({
      app: {
        sync: async (batch) => {
          const answer = await store.sync(batch)
          if (answer.outcome !== "diverged") return answer
          const [first] = batch.entries
          const alone = {
            ...batch,
            to: batch.from,
            entries: first ? [first] : [],
          }
          const { outcome } = await store.sync(alone)
          return outcome === "diverged"
            ? answer
            : { outcome: "stored", last: batch.to }
        },
      },
    }),
    ["diverged"],
  ],
  [
    "accepts only the batch that comes next",
    (store) => ({
      app: {
        sync: async (batch) => {
          const { last } = (await store.state(batch)) ?? { last: 0 }
          const isNext = batch.from === last + 1
          return isNext ? store.sync(batch) : { outcome: "gap", last }
        },
      },
    }),
    ["repeated", "diverged", "gone"],
  ],
  ["breaks with two equal batches at the same time", slowly, ["repeated"]],
  [
    "accepts a batch that skips entries",
    (store) => ({
      app: {
        sync: async (batch) => {
          const answer = await store.sync(batch)
          return answer.outcome === "gap"
            ? { outcome: "stored", last: batch.to }
            : answer
        },
      },
    }),
    ["gap"],
  ],
  [
    "does not compare a repeated entry",
    (store) => ({
      app: {
        sync: async (batch) => {
          const answer = await store.sync(batch)
          return answer.outcome === "diverged"
            ? { outcome: "stored", last: batch.to }
            : answer
        },
      },
    }),
    ["diverged"],
  ],
  [
    "deletes only the doc of the room",
    ({ deleteDoc }) => ({ options: { deleteRoom: deleteDoc } }),
    ["gone"],
  ],
  ["deletes nothing", () => ({ options: { deleteRoom: () => {} } }), ["gone"]],
  [
    "accepts a snapshot that is ahead",
    (store) => ({
      app: {
        snapshot: async (call) =>
          (await store.snapshot(call)) ?? { outcome: "stored" },
      },
    }),
    ["snapshot-ahead"],
  ],
  ["replaces the snapshot with an older one", lastDrawn, ["snapshot-late"]],
  [
    "forgets the entries after the snapshot",
    stateWith(() => ({ entries: [] })),
    [
      ...["stored", "repeated", "gap", "diverged", "snapshot"],
      ...["snapshot-ahead", "snapshot-late", "clients", "ids"],
    ],
  ],
  [
    "knows only the clientIDs of the entries it sends",
    stateWith(({ entries }) => ({
      clients: entries.flatMap(({ binds, actor }) =>
        (binds ?? []).map((client) => [client, actor]),
      ),
    })),
    ["clients"],
  ],
  [
    "does not send the ids from before",
    stateWith(() => ({ ids: undefined })),
    ["ids"],
  ],
  [
    "sends the ids of all time",
    stateWith((state) => ({
      ids: [["check-1", 1, "user:check-1"], ...idsOf(state)],
    })),
    ["ids"],
  ],
  [
    "stops at a body of 1 MB",
    behind(async (request, body) =>
      body.length > 1_000_000 ? refusing(413, "too_big") : request,
    ),
    ["large"],
  ],
  [
    "swallows a body of any size",
    behind(async (request, body) =>
      body.length > 12_000_000
        ? Response.json({ outcome: "stored", last: 1 })
        : request,
    ),
    ["too-big"],
  ],
]

function idsOf(state: object) {
  return "ids" in state && Array.isArray(state.ids) ? state.ids : []
}

describe("the check finds what an API does wrong", () => {
  test.each(BROKEN)(
    "in one that %s",
    async (_name, broken, rules) => {
      const store = memoryStore()
      const { app = {}, options = {} } = broken(store)
      const { deleteRoom } = store
      const all = optionsOf({ ...store, ...app }, { deleteRoom, ...options })
      const failed = await rulesOf(all, "failed")
      expect([...failed.keys()], [...failed.values()].join("\n")).toEqual(rules)
    },
    30_000,
  )
})

describe("what the check does not reach", () => {
  test("without `deleteRoom` and `turn`, their rules say what is missing", async () => {
    const skipped = await rulesOf(optionsOf(memoryStore()), "skipped")
    expect([...skipped]).toEqual([
      ["gone", expect.stringContaining("`deleteRoom`")],
      ...ALL.filter((name) => name.startsWith("turn-")).map((name) => [
        name,
        expect.stringContaining("`turn`"),
      ]),
    ])
  }, 30_000)

  test.each([404, 405, 501])(
    "without agents, their route may not even exist: %i",
    async (status) => {
      const store = memoryStore()
      const { fetch } = optionsOf(store)
      const options = optionsOf(store, {
        doc: false,
        fetch: async (request) =>
          request.url.endsWith("/turn")
            ? new Response("Cannot POST /turn", { status })
            : (fetch ?? globalThis.fetch)(request),
      })
      expect([...(await rulesOf(options, "failed"))]).toEqual([])
    },
    30_000,
  )

  test("in embedded, only what the relay asks for counts: the signature and the turn", async () => {
    const { turn, ...about } = testAgent()
    const all = { ...ABOUT, ...about }
    const options = optionsOf({ turn }, { mode: "embedded", turn: all })
    const results = await checkApi(options)
    expect(results.map(({ name, outcome }) => [name, outcome])).toEqual([
      ...["signature", "version"].map((name) => [name, "ok"]),
      ...["turn-first-line", "turn-end", "turn-repeated"].map((name) => [
        ...[name, "ok"],
      ]),
      // This agent sends no marks.
      ["turn-after", "skipped"],
      ["turn-cut", "ok"],
    ])
  }, 30_000)

  test("an API that is down breaks every rule, without throwing", async () => {
    const results = await checkApi({
      ...{ url: "http://127.0.0.1:1", callbackSecret: CALLBACK_SECRET },
      deleteRoom: () => {},
      turn: { ...ABOUT, isWorking: () => true, starts: () => 0 },
    })
    const names = results.filter(({ outcome }) => outcome === "failed")
    expect(names.map(({ name }) => name)).toEqual(ALL)
    expect(results[0]?.why).toContain("fetch failed: ")
  })

  test("an API that redirects gets nothing at the other URL, as with the relay", async () => {
    const seen: string[] = []
    const server = createServer((req, res) => {
      seen.push(`${req.url}`)
      res.writeHead(307, { location: `/moved${req.url}` }).end()
    }).listen(0, "127.0.0.1")
    onTestFinished(() => void server.close())
    await once(server, "listening")
    const { port } = server.address() as AddressInfo
    const url = `http://127.0.0.1:${port}/relay`
    const failed = await rulesOf(optionsOf({}, { url, fetch }), "failed")
    expect(failed.get("stored")).toBe(
      "`sync` answered 307, and the relay does not follow redirects",
    )
    expect(seen.filter((path) => !path.startsWith("/relay/"))).toEqual([])
  })

  test("without a URL or a secret, it does not even start", async () => {
    const callbackSecret = CALLBACK_SECRET
    const noUrl = checkApi({ url: "/internal/relay", callbackSecret })
    await expect(noUrl).rejects.toThrow("not the URL")
    const noSecret = checkApi({ url: "https://api.test", callbackSecret: "" })
    await expect(noSecret).rejects.toThrow("`callbackSecret`")
  })

  test.each([
    [["user:ana", "agent:writer"]],
    [["user:ana", "user:ana", "agent:writer"]],
    [["user:ana", "user:bia", "carl"]],
  ])("nor with %j as the people", async (people) => {
    const checking = checkApi(optionsOf(memoryStore(), { people }))
    await expect(checking).rejects.toThrow("`people`")
  })

  test("nor with a conversation that the relay refuses", async () => {
    const checking = checkApi(
      optionsOf(memoryStore(), { conversation: "a chat" }),
    )
    await expect(checking).rejects.toThrow("a chat")
  })
})

const OF_THE_DOC = [
  ...["snapshot", "snapshot-ahead", "snapshot-late", "clients", "large"],
]

/** An app that has its own names, and keeps only conversations. */
function pickyApp() {
  const store = memoryStore()
  const { app, about } = wholeApi(store)
  const rooms = new Set<string>()
  const known = new Set(["user:ana", "user:bia", "agent:writer"])
  const isKnown = ({ actor, by }: LogEntry) =>
    known.has(actor) && (by === null || known.has(by))
  const allow = (room: string, block: string) => {
    if (!rooms.has(room)) throw new Error(`no such room: ${room}`)
    if (block !== "conversation:general") throw new Error(`no such ${block}`)
  }
  const options = optionsOf(
    {
      turn: app.turn,
      state: async ({ room, block }) => {
        allow(room, block)
        return store.state({ room, block })
      },
      sync: async (batch) => {
        allow(batch.room, batch.block)
        if (!batch.entries.every(isKnown)) throw new Error("unknown author")
        return app.sync(batch)
      },
    },
    {
      doc: false,
      deleteRoom: store.deleteRoom,
      turn: about,
      room: async () => {
        const room = `org_1:chat:${rooms.size}`
        rooms.add(room)
        return room
      },
    },
  )
  const people = [...known]
  return { options: { ...options, conversation: "general", people }, about }
}

describe("an app with its own names, that keeps only conversations", () => {
  test("meets the rules of what it keeps, and the ones of the doc are skipped", async () => {
    const results = await checkApi(pickyApp().options)
    const but = (outcome: string) =>
      results.filter((result) => result.outcome === outcome)
    expect(but("failed")).toEqual([])
    const skipped = but("skipped")
    expect(skipped.map(({ name }) => name)).toEqual(OF_THE_DOC)
    for (const { why } of skipped) expect(why).toContain("`doc`")
  }, 30_000)

  test("breaks the rules with the names of the check", async () => {
    vi.spyOn(console, "error").mockReturnValue()
    const { options } = pickyApp()
    const { conversation: _, people: __, ...rest } = options
    expect((await rulesOf(rest, "failed")).has("stored")).toBe(true)
  }, 30_000)

  test("may refuse in its own words: the relay reads only the status", async () => {
    const { options } = pickyApp()
    const { fetch = globalThis.fetch } = options
    const failed = await rulesOf(
      {
        ...options,
        fetch: async (request) => {
          const answer = await fetch(request)
          const isOwn = answer.ok || answer.status === 404
          return isOwn ? answer : new Response("Forbidden", { status: 403 })
        },
      },
      "failed",
    )
    expect([...failed]).toEqual([])
  }, 30_000)
})
