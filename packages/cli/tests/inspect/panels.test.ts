import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Relay } from "@netunolabs/relay-server"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import {
  ACT_HEADER,
  type CallDetail,
  type CallRow,
  type ChaosDone,
  type ConversationView,
  type DocView,
  type FrameRow,
  type LineRow,
  type LiveMessage,
  type MetricRow,
  type PersonRow,
  type RoomInfo,
  type RoomRow,
  type Rows,
  type SqlAnswer,
  type Status,
} from "../../src/inspect/protocol.ts"
import { startIn } from "../running.ts"
import { openApp } from "../stage.ts"
import { Tab, until } from "../tab.ts"

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const room = "room"

/** A real `start`, with two people in a room that has a doc and a conversation. */
async function live(...args: string[]) {
  const root = mkdtempSync(join(tmpdir(), "relay-panels-"))
  const running = await startIn(root, "--fast", ...args)
  const { url } = running
  const [ana, bia] = [new Tab(url, "ana", room), new Tab(url, "bia", room)]
  const fetchFrom = async <T>(path: string, init: RequestInit = {}) => {
    const res = await fetch(`${url}/_inspect/api${path}`, init)
    const body: unknown = await res.json()
    if (!res.ok) throw new Error(`${path}: ${JSON.stringify(body)}`)
    return body as T
  }
  return {
    ...{ running, url, root, ana, bia, get: fetchFrom },
    post: <T>(path: string, body: object) =>
      fetchFrom<T>(path, {
        ...{ method: "POST", headers: { [ACT_HEADER]: "1" } },
        body: JSON.stringify(body),
      }),
    async enter() {
      await Promise.all([ana.entered(), bia.entered()])
      const [text, chat] = [await ana.text(), await bia.chat()]
      text.write("Once upon a time")
      await text.saved()
      return { text, chat }
    },
    async stop() {
      ana.leave()
      bia.leave()
      await running.stop()
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

type Here = Awaited<ReturnType<typeof live>>

describe("the panels of a start", () => {
  let here: Here
  beforeAll(async () => {
    here = await live()
    const { chat } = await here.enter()
    chat.conversation.post({ text: "what time is it?", to: ["agent:clock"] })
    await until(() => chat.said.length === 2, "the answer")
    const isKept = async () => {
      const { blocks } = await here.get<RoomInfo>(`/rooms/${room}/info`)
      return blocks.every(({ pending }) => pending === 0)
    }
    await until(isKept, "everything is delivered")
  })
  afterAll(() => here.stop())

  test("start says where the screen is, and the screen says what start is", async () => {
    const { running, url, get, root } = here
    expect(running.out).toContain(`${url}/_inspect`)
    expect(await get<Status>("/status")).toMatchObject({
      ...{ place: "local", url, mode: "embedded", api: null },
      ...{ agent: "example", folder: expect.stringContaining(root) },
    })
  })

  test("the name of a room is kept next to the rooms, and only if someone got in", async () => {
    const socket = new WebSocket(`${here.url.replace("http", "ws")}/rooms/spam`)
    const closed = Promise.withResolvers<void>()
    socket.onclose = () => closed.resolve()
    await closed.promise
    const names = join(here.root, ".relay", "state", "room-names.txt")
    expect(readFileSync(names, "utf8").split("\n")).toEqual(["", room])
  })

  test("rooms: the connections, the blocks and the heat", async () => {
    const { rooms } = await here.get<{ rooms: RoomRow[] }>("/rooms")
    expect(rooms).toMatchObject([
      {
        ...{ room, heat: "hot", connections: 2 },
        blocks: [{ block: "doc" }, { block: "conversation:chat", lines: 2 }],
      },
    ])
    expect(rooms[0]?.bytes).toBeGreaterThan(1_000)
  })

  test("people: the tab of each one, with the ticket and without the signature", async () => {
    const { people } = await here.get<{ people: PersonRow[] }>(
      `/rooms/${room}/people`,
    )
    const { lines } = await here.get<{ lines: LineRow[] }>("/lines")
    expect(people.map(({ name }) => name).sort()).toEqual(["ana", "bia"])
    for (const { actor, line, ticket, id } of people) {
      expect(ticket?.claims).toMatchObject({ sub: actor, room })
      expect(lines.find((one) => one.id === line)).toMatchObject({
        ...{ person: actor, connection: id },
      })
    }
  })

  test("blocks: what the room says of each one, and how much space it takes", async () => {
    const info = await here.get<RoomInfo>(`/rooms/${room}/info`)
    expect(info).toMatchObject({ room, mode: "embedded", connections: 2 })
    const [doc, chat] = info.blocks
    expect(doc).toMatchObject({ block: "doc", loaded: true, stopped: null })
    expect(doc?.doc).toMatchObject({ editor: 1, blocked: null })
    expect(doc?.bytes).toBeGreaterThan(10)
    expect(chat).toMatchObject({
      ...{
        block: "conversation:chat",
        seq: 2,
        conversation: { turns: 0, waiting: 0 },
      },
    })
  })

  test("content: the doc by field, the messages and the history", async () => {
    const doc = await here.get<DocView>(`/rooms/${room}/doc`)
    expect(doc.fields).toMatchObject([
      {
        ...{ field: "default", text: "Once upon a time" },
        nodes: [{ tag: "paragraph", children: [{ text: "Once upon a time" }] }],
      },
    ])
    const path = `/rooms/${room}/conversations/chat`
    const { messages, waiting } = await here.get<ConversationView>(path)
    expect(messages.map(({ actor }) => actor)).toEqual([
      ...["user:bia", "agent:clock"],
    ])
    expect(waiting).toEqual([])
    const past = await here.get<ConversationView>(`${path}/history?max=1`)
    expect(past.messages).toHaveLength(1)
  })

  test("frames: the ones of the browser, of workerd and of the doc can be read", async () => {
    const { rows } = await here.get<Rows<FrameRow>>("/frames?max=5000")
    const types = new Set(rows.map(({ way, type }) => `${way} ${type}`))
    for (const type of [
      ...["received init", "sent doc:open", "sent doc:edit", "sent post"],
      ...["received doc:saved", "received turn", "received message"],
    ])
      expect(types).toContain(type)
    expect(rows.filter(({ type }) => type === "?")).toEqual([])
    const edit = rows.find(({ about }) => about.includes("Once upon a time"))
    expect(edit).toMatchObject({ way: "sent", person: "user:ana", room })
    // The browser and workerd agree on compression: a repeated frame takes almost no space.
    expect(rows.some(({ bytes, wire }) => wire < bytes / 2)).toBe(true)
  })

  test("calls: the question to the agent, with both bodies", async () => {
    const { rows } = await here.get<Rows<CallRow>>("/calls")
    const [turn] = rows
    expect(rows).toHaveLength(1)
    expect(turn).toMatchObject({ leg: "agent", route: "turn", status: 200 })
    const { sent, received } = await here.get<CallDetail>(`/calls/${turn?.n}`)
    expect(sent.content).toMatchObject({ is: "json", value: { room } })
    expect(received.bytes).toBeGreaterThan(100)
  })

  test("metrics: what the room measured, added up", async () => {
    const { metrics } = await here.get<{ metrics: MetricRow[] }>("/metrics")
    const sync = metrics.find(({ of }) => of === "sync")
    expect(sync?.outcomes.stored).toBeGreaterThan(0)
  })

  test("sql: what is saved right now", async () => {
    const { rows } = await here.post<SqlAnswer>("/sql", {
      ...{ room, of: "archive" },
      query:
        "SELECT actor FROM lines WHERE block = 'conversation:chat' ORDER BY seq",
    })
    expect(rows).toEqual([["user:bia"], ["agent:clock"]])
  })

  test("asking a room that does not exist does not create it", async () => {
    await expect(here.get("/rooms/nobody/info")).rejects.toThrow(
      "there is no room",
    )
    const { rooms } = await here.get<{ rooms: RoomRow[] }>("/rooms")
    expect(rooms.map((row) => row.room)).toEqual([room])
  })

  test("no secret of the folder leaves the process", async () => {
    const { root, get } = here
    const file = join(root, ".relay", "keys.json")
    const { key, secret, callbackSecret } = JSON.parse(
      readFileSync(file, "utf8"),
    )
    const { rows: calls } = await get<Rows<CallRow>>("/calls")
    const { rows: frames } = await get<Rows<FrameRow>>("/frames?max=5000")
    const all = await Promise.all(
      [
        ...["/status", "/rooms", "/lines", "/metrics", "/logs", "/faults"],
        ...["info", "people", "doc", "conversations/chat"].map(
          (what) => `/rooms/${room}/${what}`,
        ),
        ...calls.map(({ n }) => `/calls/${n}`),
        ...frames.map(({ n }) => `/frames/${n}`),
      ].map((path) => get<unknown>(path)),
    )
    const said = JSON.stringify([calls, frames, all])
    expect(said).toContain("user:ana")
    for (const hidden of [key.d, secret, callbackSecret])
      expect(said).not.toContain(hidden)
    // A whole JWT: three parts, and the last one is the signature.
    expect(said).not.toMatch(/eyJ[\w-]+\.[\w-]+\.[\w-]{20,}/)
  })
})

describe("an open screen", () => {
  let here: Here
  beforeAll(async () => {
    here = await live()
  })
  afterAll(() => here.stop())

  test("hears what happens, without asking", async () => {
    const heard: LiveMessage[] = []
    const { url, enter, post, bia } = here
    const socket = new WebSocket(`${url.replace("http", "ws")}/_inspect/live`)
    socket.addEventListener("message", ({ data }) => {
      heard.push(JSON.parse(data))
    })
    const of = <T extends LiveMessage["t"]>(t: T) =>
      heard.filter((one): one is Extract<LiveMessage, { t: T }> => one.t === t)
    await until(() => heard.length, "the start")
    expect(heard[0]).toMatchObject({ t: "hello", lines: [], faults: [] })

    const { chat } = await enter()
    chat.conversation.post({ text: "hi", to: ["agent:echo"] })
    await until(() => chat.said.length === 2, "the answer")
    const frames = () => of("frames").flatMap(({ rows }) => rows)
    await until(
      () => frames().some(({ type }) => type === "post"),
      "the frames",
    )
    const numbers = frames().map(({ n }) => n)
    expect(numbers).toEqual(numbers.map((_, i) => i + 1))
    const calls = () => of("calls").flatMap(({ rows }) => rows)
    await until(() => calls().some(({ totalMs }) => totalMs), "the call")
    await until(() => of("rooms").length, "the rooms")
    await until(() => of("lines").at(-1)?.lines.length === 2, "the connections")

    const ask = { do: "freeze", person: "user:bia", for: 30_000 }
    const done = await post<ChaosDone>("/chaos", ask)
    expect(done.faults).toHaveLength(1)
    await until(() => of("faults").at(-1)?.faults.length, "the fault")
    const isFrozen = () =>
      of("lines")
        .at(-1)
        ?.lines.some((line) => line.isFrozen)
    await until(isFrozen, "the frozen connection")
    await post<ChaosDone>("/chaos", { do: "clear" })
    await until(
      () => !of("faults").at(-1)?.faults.length,
      "the fault is cleared",
    )
    bia.leave()
    await until(() => of("lines").at(-1)?.lines.length === 1, "bia leaves")
    socket.close()
  })
})

test("in api mode, every delivery to the app shows up, and so does one that failed", async () => {
  const app = await openApp()
  const here = await live("--api", app.api)
  try {
    const { root, get, enter } = here
    const keys = JSON.parse(
      readFileSync(join(root, ".relay", "keys.json"), "utf8"),
    )
    app.serve(new Relay(keys))
    await enter()
    const calls = async () => (await get<Rows<CallRow>>("/calls")).rows
    const syncIn = async () =>
      (await calls()).find(({ route, status }) => route === "sync" && status)
    const sync = await until(syncIn, "a delivery with an answer")
    expect(sync).toMatchObject({ leg: "api", room, status: 200 })
    expect((await calls()).some(({ route }) => route === "state")).toBe(true)
    const status = await get<Status>("/status")
    expect(status).toMatchObject({ mode: "api", api: app.api })

    app.stop()
    const text = await here.bia.text()
    text.write("with nobody to keep it")
    await until(
      async () => (await calls()).some(({ failure }) => failure),
      "the delivery that failed",
    )
    const failed = (await calls()).find(({ failure }) => failure)
    expect(failed).toMatchObject({ status: null, failure: "ECONNREFUSED" })
  } finally {
    await here.stop()
    app.stop()
  }
})
