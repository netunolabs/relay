import { randomBytes } from "node:crypto"
import { constants, createDeflateRaw } from "node:zlib"
import { packDoc, packOpen } from "@netunolabs/relay-contract"
import { describe, expect, onTestFinished, test } from "vitest"
import * as Y from "yjs"
import { Recorder } from "../../src/inspect/frames/recorder.ts"
import { MAX_BODY_BYTES, MAX_FRAMES } from "../../src/inspect/protocol.ts"
import type { Line, Lines, Watcher } from "../../src/local/lines.ts"
import { until } from "../tab.ts"
import {
  CLAIMS,
  frame,
  OP,
  passing,
  recorded,
  SIGNATURE,
  squeezed,
} from "./passing.ts"

const DEFLATE = "sec-websocket-extensions: permessage-deflate"
const masked = { isMasked: true }

const json = (value: unknown) => JSON.stringify(value)

/** Random bytes that never start like a binary of the doc. */
const noise = (size: number) =>
  Buffer.concat([Buffer.of(0), randomBytes(size - 1)])

/** Compresses many messages with the same context, as the browser and `workerd` do. */
async function together(messages: string[]): Promise<Buffer[]> {
  const stream = createDeflateRaw()
  const all: Buffer[] = []
  let parts: Buffer[] = []
  stream.on("data", (piece: Buffer) => parts.push(piece))
  for (const message of messages) {
    await new Promise((done) => stream.write(message, done))
    await new Promise<void>((done) => {
      stream.flush(constants.Z_SYNC_FLUSH, () => done())
    })
    all.push(Buffer.concat(parts).subarray(0, -4))
    parts = []
  }
  return all
}

describe("the recording of the frames", () => {
  test("says who sent each one, which way it went and what it means", async () => {
    const wire = await passing()
    const { tab, room, recorder } = wire
    const began = Date.now()
    room.write(
      frame(
        OP.text,
        json({ t: "init", me: "ab12", level: "write", people: [] }),
      ),
    )
    await recorded(wire, 1)
    tab.write(frame(OP.text, "ping", masked))
    const [first, second] = await recorded(wire, 2)
    const from = {
      ...{ line: "c1", room: "room", person: "user:ana", name: "Ana" },
    }
    expect(first).toMatchObject({
      n: 1,
      way: "received",
      type: "init",
      ...from,
    })
    expect(second).toMatchObject({ n: 2, way: "sent", type: "ping", ...from })
    expect(second).toMatchObject({ bytes: 4, wire: 10 })
    const hours = [began, first?.at, second?.at, Date.now()].map(Number)
    expect(hours).toEqual([...hours].sort((a, b) => a - b))
    const [line] = recorder.lines()
    expect(line).toMatchObject({
      ...{ id: "c1", connection: "ab12", ticket: { claims: CLAIMS } },
      ...{ sent: { frames: 1, bytes: 10 }, received: { frames: 1 } },
    })
  })

  test("does not change a byte of what goes through, in pieces of any size", async () => {
    const wire = await passing()
    const { tab, room, heard } = wire
    const sent = Buffer.concat([
      frame(OP.text, "ping", masked),
      frame(OP.binary, noise(300), masked),
      frame(OP.text, "x".repeat(70_000), masked),
      frame(OP.ping, "a", masked),
      frame(OP.text, "ping", masked),
    ])
    for (let i = 0; i < 40; i++) {
      tab.write(sent.subarray(i, i + 1))
      await new Promise((done) => setImmediate(done))
    }
    tab.write(sent.subarray(40))
    const received = Buffer.concat([
      frame(OP.text, "pong"),
      frame(OP.binary, noise(200_000)),
    ])
    room.write(received)
    const rows = await recorded(wire, 7)
    await until(() => heard.tab.length === received.length, "the tab hears")
    await until(() => heard.room.length === sent.length, "the room hears")
    expect(heard.room.equals(sent)).toBe(true)
    expect(heard.tab.equals(received)).toBe(true)
    const said = (way: string) =>
      rows.filter((row) => row.way === way).map(({ type }) => type)
    expect(said("sent")).toEqual(["ping", "?", "?", "ws:ping", "ping"])
    expect(said("received")).toEqual(["pong", "?"])
  })

  test("joins a split message, with a ping in the middle of it", async () => {
    const wire = await passing()
    const text = json({ t: "event", name: "x", data: "hello" })
    const bytes = Buffer.from(text)
    wire.tab.write(
      Buffer.concat([
        frame(OP.text, bytes.subarray(0, 5), { ...masked, isLast: false }),
        frame(OP.ping, "", masked),
        frame(OP.more, bytes.subarray(5, 30), { ...masked, isLast: false }),
        frame(OP.more, bytes.subarray(30), masked),
      ]),
    )
    const rows = await recorded(wire, 2)
    expect(rows.map(({ type }) => type)).toEqual(["ws:ping", "event"])
    const { body } = wire.recorder.find(2) ?? {}
    expect(body?.content).toEqual({ is: "json", value: JSON.parse(text) })
  })

  test("inflates what comes compressed, with the context kept from frame to frame", async () => {
    const wire = await passing({ extensions: DEFLATE })
    const texts = [1, 2, 3].map((n) =>
      json({ t: "event", name: "moved", data: { n, who: "ana" } }),
    )
    const all = await together(texts)
    // The second one can only be read with what the first one taught.
    expect(all[1]?.length).toBeLessThan((all[0]?.length ?? 0) / 2)
    for (const data of all)
      wire.tab.write(frame(OP.text, data, { ...masked, isCompressed: true }))
    await recorded(wire, 3)
    for (const [i, text] of texts.entries()) {
      const { body, bytes, wire: size } = wire.recorder.find(i + 1) ?? {}
      expect(body?.content).toEqual({ is: "json", value: JSON.parse(text) })
      expect(bytes).toBe(text.length)
      expect(size).toBe((all[i]?.length ?? 0) + 6)
    }
  })

  test("inflates it too when both sides agreed to reset the context in each frame", async () => {
    const wire = await passing({
      extensions: `${DEFLATE}; client_no_context_takeover`,
    })
    for (const data of ["ping", "ping"])
      wire.tab.write(
        frame(OP.text, squeezed(data), { ...masked, isCompressed: true }),
      )
    const rows = await recorded(wire, 2)
    expect(rows.map(({ type }) => type)).toEqual(["ping", "ping"])
  })

  test("shows a frame it cannot read as such, and goes on with the rest", async () => {
    const wire = await passing({ extensions: DEFLATE })
    const { tab, room, heard, recorder } = wire
    const bad = Buffer.concat([
      frame(OP.text, randomBytes(40), { ...masked, isCompressed: true }),
      frame(OP.text, "{broken", masked),
      frame(OP.binary, Buffer.from([1, 2]), masked),
      frame(OP.text, json({ t: 7 }), masked),
      frame(OP.text, "ping", masked),
    ])
    tab.write(bad)
    room.write(frame(OP.text, "pong"))
    const rows = await recorded(wire, 6)
    const sent = rows.filter(({ way }) => way === "sent")
    expect(sent.map(({ type }) => type)).toEqual(["?", "?", "?", "?", "ping"])
    for (const { n } of sent.slice(0, 4))
      expect(recorder.find(n)?.flaw).toEqual(expect.any(String))
    await until(() => heard.room.length === bad.length, "the room hears")
    expect(heard.room.equals(bad)).toBe(true)
  })

  test("lets through what is not WebSocket, and says that it stopped reading", async () => {
    const wire = await passing()
    const { tab, heard } = wire
    const noise = Buffer.concat([Buffer.from([0xf3, 0x11]), randomBytes(500)])
    tab.write(noise)
    const [row] = await recorded(wire, 1)
    expect(row).toMatchObject({ type: "?", way: "sent" })
    tab.write(frame(OP.text, "ping", masked))
    await until(() => heard.room.length === noise.length + 10, "the room hears")
    expect(wire.recorder.last).toBe(1)
  })

  test("shows a refused connection with its status", async () => {
    const wire = await passing({
      answer: "HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n",
    })
    const [row] = await recorded(wire, 1)
    expect(row).toMatchObject({ type: "http", way: "received" })
    expect(row?.about).toContain("503")
  })

  test("reads the binaries of the doc, and says what the edit does", async () => {
    const wire = await passing()
    const doc = new Y.Doc()
    const update = (change: () => void) => {
      const before = Y.encodeStateVector(doc)
      change()
      return Y.encodeStateAsUpdate(doc, before)
    }
    const text = doc.getText("body")
    const wrote = update(() => text.insert(0, "Once upon a time"))
    wire.tab.write(
      Buffer.concat(
        [
          packOpen({ n: 1, editor: 3, vector: new Uint8Array() }),
          packDoc("edit", 2, wrote),
        ].map((data) => frame(OP.binary, Buffer.from(data), masked)),
      ),
    )
    wire.room.write(frame(OP.binary, Buffer.from(packDoc("saved", 2))))
    const rows = await recorded(wire, 3)
    const types = rows.map(({ type }) => type).sort()
    expect(types).toEqual(["doc:edit", "doc:open", "doc:saved"])
    const edit = rows.find(({ type }) => type === "doc:edit")
    expect(edit?.about).toContain("Once upon a time")
    const { doc: seen } = wire.recorder.find(edit?.n ?? 0) ?? {}
    expect(seen?.update).toMatchObject({ text: "Once upon a time", deleted: 0 })
    expect(seen?.update?.structs).toHaveLength(1)
  })

  test("says how far the room saved, and when the tab asks to save now", async () => {
    const wire = await passing()
    wire.tab.write(frame(OP.text, json({ t: "save" }), masked))
    await recorded(wire, 1)
    for (const said of [packDoc("saved", 7), packDoc("saved"), packDoc("ask")])
      wire.room.write(frame(OP.binary, Buffer.from(said)))
    const rows = await recorded(wire, 4)
    expect(rows.map(({ about }) => about)).toEqual([
      "asks to save now",
      "saved up to edit 7, and everything this tab received",
      "saved everything this tab received",
      "says how far it saved, and asks for what is missing",
    ])
  })

  test("shows the contract code in a close", async () => {
    const wire = await passing()
    const why = Buffer.alloc(2)
    why.writeUInt16BE(4401)
    wire.room.write(
      frame(OP.close, Buffer.concat([why, Buffer.from("ticket")])),
    )
    await recorded(wire, 1)
    expect(wire.recorder.find(1)).toMatchObject({
      type: "ws:close",
      close: { code: 4401, reason: "ticket", name: "bad_ticket" },
    })
  })

  test("keeps the last 5,000, and lists them in pages", async () => {
    const wire = await passing()
    const { tab, recorder } = wire
    const one = frame(OP.text, "ping", masked)
    const [extra, all] = [10, MAX_FRAMES + 10]
    tab.write(Buffer.concat(Array.from({ length: all }, () => one)))
    await recorded(wire, all)
    expect(recorder.find(extra)).toBeNull()
    expect(recorder.find(extra + 1)).not.toBeNull()
    const last = recorder.rows({ max: 3 })
    expect(last.rows.map(({ n }) => n)).toEqual([all - 2, all - 1, all])
    expect(last.hasMore).toBe(true)
    const before = recorder.rows({ before: extra + 3, max: 50 })
    expect(before.rows.map(({ n }) => n)).toEqual([extra + 1, extra + 2])
    expect(before.hasMore).toBe(false)
  })

  test("filters by type, person, room and connection", async () => {
    const wire = await passing()
    const { recorder } = wire
    wire.tab.write(
      Buffer.concat([
        frame(OP.text, "ping", masked),
        frame(OP.text, json({ t: "open", block: "doc" }), masked),
      ]),
    )
    await recorded(wire, 2)
    const count = (ask: object) => recorder.rows(ask).rows.length
    expect(count({ type: "ping" })).toBe(1)
    expect(count({ room: "room", person: "user:ana", line: "c1" })).toBe(2)
    for (const other of [{ room: "x" }, { person: "user:bia" }, { line: "c2" }])
      expect(count(other)).toBe(0)
  })

  test("keeps only the start of a body over the limit", async () => {
    const wire = await passing()
    const { tab, recorder } = wire
    const size = MAX_BODY_BYTES + 5_000
    tab.write(
      frame(OP.text, json({ t: "event", data: "x".repeat(size) }), masked),
    )
    const [row] = await recorded(wire, 1)
    expect(row?.type).toBe("event")
    const { body } = recorder.find(1) ?? {}
    expect(body).toMatchObject({ isWhole: false, bytes: row?.bytes })
    expect(JSON.stringify(body).length).toBeLessThan(size)
  })

  test("drops the oldest bodies before memory goes over the limit", async () => {
    const wire = await passing()
    const { tab, recorder } = wire
    const one = frame(
      ...([OP.text, json({ t: "event", data: "x".repeat(200_000) })] as const),
      masked,
    )
    for (let i = 0; i < 200; i++) tab.write(one)
    await recorded(wire, 200)
    expect(recorder.find(1)?.body.content).toEqual({ is: "gone" })
    expect(recorder.find(200)?.body.content.is).toBe("json")
    expect(recorder.rows({ max: 200 }).rows).toHaveLength(200)
  })

  test("during a burst, stops for the tab that sent it, and not for a quiet one", async () => {
    let follow: (line: Line) => void = () => {}
    const recorder = new Recorder({
      opened(listener: typeof follow) {
        follow = listener
        return () => {}
      },
    } as Lines)
    onTestFinished(() => recorder.close())
    /** An open connection without sockets: the burst arrives before anyone reads it. */
    const open = (id: string) => {
      const watchers: Watcher[] = []
      const watch = (watcher: Watcher) => watchers.push(watcher)
      follow({ id, claims: {}, headers: {}, watch } as unknown as Line)
      const [watcher = {}] = watchers
      watcher.sent?.(Buffer.from("GET / HTTP/1.1\r\n\r\n"))
      watcher.received?.(Buffer.from("HTTP/1.1 101 x\r\n\r\n"))
      return watcher
    }
    const [loud, quiet] = [open("loud"), open("quiet")]
    await recorder.settled()
    const ping = () => quiet.sent?.(frame(OP.text, "ping", masked))
    ping()
    loud.received?.(frame(OP.binary, Buffer.alloc(65_000_000)))
    ping()
    loud.received?.(frame(OP.text, "pong"))
    await recorder.settled()
    ping()
    await recorder.settled()
    const said = (line: string) =>
      recorder.rows({ line }).rows.map(({ type }) => type)
    expect(said("quiet")).toEqual(["ping", "ping", "ping"])
    expect(said("loud")).toEqual(["?"])
    const [stopped] = recorder.rows({ line: "loud" }).rows
    expect(recorder.find(stopped?.n ?? 0)?.flaw).toContain(
      "the recording stopped",
    )
  })

  test("says what happened to an answer that did not end", async () => {
    const wire = await passing()
    const ends = [
      { status: "done", parts: [{ type: "text", text: "ready" }] },
      { status: "failed", parts: [], reason: "http_500" },
      {
        ...{ status: "interrupted", reason: "cut" },
        parts: [{ type: "text", text: "half" }],
      },
      { status: "stopped", parts: [{ type: "text", text: "half" }] },
    ]
    for (const end of ends) {
      const message = { actor: "agent:max", ...end }
      const said = json({ t: "message", conversation: "chat", message })
      wire.room.write(frame(OP.text, said))
    }
    const rows = await recorded(wire, ends.length)
    expect(rows.map(({ about }) => about)).toEqual([
      'agent:max in chat: "ready"',
      "agent:max in chat: did not answer (http_500)",
      'agent:max in chat: "half", interrupted (cut)',
      'agent:max in chat: "half", stopped',
    ])
  })

  test("never shows the signature of a ticket", async () => {
    const wire = await passing()
    wire.tab.write(frame(OP.text, "ping", masked))
    const rows = await recorded(wire, 1)
    const all = [rows, wire.recorder.lines(), wire.recorder.find(1)]
    expect(JSON.stringify(all)).toContain("user:ana")
    expect(JSON.stringify(all)).not.toContain(SIGNATURE)
  })

  test("takes a closed connection off the list, and keeps its frames", async () => {
    const wire = await passing()
    const { tab, recorder } = wire
    tab.write(frame(OP.text, "ping", masked))
    await recorded(wire, 1)
    tab.destroy()
    await until(() => !recorder.lines().length, "the connection leaves")
    expect(recorder.rows({ type: "ping" }).rows).toHaveLength(1)
  })

  test("adds a row for a connection that drops without a close, and does not count it as a frame", async () => {
    const wire = await passing()
    const { tab, recorder, lines } = wire
    tab.write(frame(OP.text, "ping", masked))
    await recorded(wire, 1)
    const began = Date.now()
    const [line] = lines.all
    line?.cut()
    const [, lost] = await recorded(wire, 2)
    expect(lost).toMatchObject({
      ...{ n: 2, type: "ws:lost", line: "c1", person: "user:ana" },
      ...{ room: "room", bytes: 0, wire: 0 },
    })
    expect(lost?.at).toBeGreaterThanOrEqual(began)
    expect(recorder.find(2)?.flaw).toBeUndefined()
  })

  test.for<
    [what: string, rows: number, last: Buffer | string, answer?: string]
  >([
    ["closed", 1, frame(OP.close, "")],
    ["can no longer be read", 1, Buffer.from([0xf3, 0x11])],
    ["was refused", 1, "", "HTTP/1.1 503 x\r\n\r\n"],
    ["never opened", 0, "", ""],
  ])(
    "does not add that row for one that %s",
    async ([, rows, last, answer]) => {
      const wire = await passing(answer === undefined ? {} : { answer })
      const { recorder, room, lines } = wire
      room.write(last)
      await recorded(wire, rows)
      const [line] = lines.all
      line?.cut()
      await until(() => !recorder.lines().length, "the connection leaves")
      await recorder.settled()
      await new Promise((done) => setImmediate(done))
      expect(recorder.last).toBe(rows)
    },
  )
})
