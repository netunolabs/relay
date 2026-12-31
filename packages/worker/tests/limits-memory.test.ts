import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import {
  Close,
  conversationBlock,
  DOC,
  type LogEntry,
  MARK,
  toBase64,
} from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { Flow } from "../src/room/flow.ts"
import { pageWith, Y } from "./doc-peer.ts"
import {
  dial,
  type FakeApi,
  limit,
  mockApi,
  stubOf,
  ticket,
  until,
  wait,
  wiki,
} from "./harness.ts"
import { DOC_QUERY, opening, RawTab, saved } from "./raw-tab.ts"

const MB = 1_000_000
const NOT_READING = "not reading"
const encoder = new TextEncoder()
const query = (...conversations: string[]) =>
  conversations.map((f) => `conversation=${f}`).join("&")

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

/** A connection that receives, never proves that it read and does not answer the close. */
async function mute(name: string, actor: string, asks = "") {
  const token = await ticket(name, actor)
  const ws = await dial(name, token, undefined, asks && `?${asks}`)
  ws.binaryType = "arraybuffer"
  const one = { ws, bytes: 0, closed: "" }
  ws.addEventListener("message", ({ data }) => {
    one.bytes +=
      typeof data === "string"
        ? encoder.encode(data).byteLength
        : (data as ArrayBuffer).byteLength
  })
  ws.addEventListener("close", ({ code, reason }) => {
    one.closed = code === Close.limited ? reason : String(code)
  })
  ws.accept({ allowHalfOpen: true })
  await until(() => one.bytes || one.closed, "init")
  return one
}
type Mute = Awaited<ReturnType<typeof mute>>

const many = <T>(count: number, open: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: count }, (_, i) => open(i)))

const held = (all: Mute[]) => all.reduce((sum, m) => sum + m.bytes, 0) / MB

async function calm(all: Mute[]) {
  for (let last = -1; last !== held(all); await wait(1_300)) last = held(all)
}

/** How much the room thinks this person's open connections have not read yet. */
const owedBy = (name: string, person: string): Promise<number> =>
  runInDurableObject(stubOf(name), (o: DurableObject) => {
    const { ctx, flow } = o as unknown as {
      ctx: DurableObjectState
      flow: Flow
    }
    return ctx
      .getWebSockets(person)
      .filter((ws) => ws.readyState === WebSocket.OPEN)
      .map((ws) => flow.owed((ws.deserializeAttachment() as { id: string }).id))
      .reduce((sum, owed) => sum + owed / MB, 0)
  }) as Promise<number>

/** The room knows that this tab has read everything it was sent. */
const hasRead = (name: string, tab: RawTab): Promise<boolean> =>
  runInDurableObject(stubOf(name), (o: DurableObject) => {
    const { flow } = o as unknown as { flow: Flow }
    return flow.owed(String(tab.of("init")[0]?.me)) === 0
  }) as Promise<boolean>

/** Sends half a MB to everyone in the room. */
const pour = (name: string) =>
  runInDurableObject(stubOf(name), (o: DurableObject) => {
    const frame = JSON.stringify({ t: "pad", pad: "x".repeat(500_000) })
    ;(o as unknown as { broadcast(f: string): void }).broadcast(frame)
  })

function bigDoc(name: string) {
  const doc = pageWith("x".repeat(2_800_000))
  const data = toBase64(Y.encodeStateAsUpdate(doc))
  const who = { actor: "user:eva", by: null, at: Date.now() }
  const binds = [doc.clientID]
  api.fill(name, DOC, [{ seq: 1, kind: "update", ...who, binds, data }])
}

/** Close to 1 MB in 3-byte characters. */
const wide = (): LogEntry[] =>
  Array.from({ length: 16 }, (_, i) => {
    const parts = [{ type: "text", text: "語".repeat(20_000) }]
    const message = JSON.stringify({ id: `m${i}`, parts, status: "done" })
    const who = { actor: "user:eva", by: null, at: Date.now(), binds: null }
    const data = toBase64(encoder.encode(message))
    return { seq: i + 1, kind: "message", ...who, data }
  })

describe("one person alone does not fill the room", () => {
  test("with twenty connections waiting for the same load: they receive in a queue", async () => {
    const name = wiki()
    bigDoc(name)
    api.delayMs = 500
    const all = await many(20, () => mute(name, "user:mal", DOC_QUERY))
    await until(() => held(all) > 8, "the first ones", 10_000)
    await calm(all)
    expect(held(all)).toBeLessThan(12)
  })

  test("opening one at a time, in waves: those already closed count too", async () => {
    const name = wiki()
    await limit(name, { readMs: 200 })
    bigDoc(name)
    const all = await many(20, () => mute(name, "user:mal"))
    for (const m of all) m.ws.send(opening())
    await until(() => held(all) > 24, "the ceiling", 20_000)
    const out = () => all.filter((m) => m.closed)
    await until(() => out().length > 6, "the last wave out")
    await calm(all)
    expect(held(all)).toBeLessThan(28)
  })

  test("not even with 3-byte characters, which take three times the space", async () => {
    const name = wiki()
    const conversations = ["a", "b", "c", "d"]
    for (const conversation of conversations)
      api.fill(name, conversationBlock(conversation), wide())
    const all = await many(18, () =>
      mute(name, "user:mal", query(...conversations)),
    )
    await calm(all)
    expect(held(all)).toBeLessThan(12)
  })
})

test("whoever owes more than 8 MB leaves in the sweep, even in an almost idle room", async () => {
  const name = wiki()
  await limit(name, { readMs: 60_000 })
  for (const conversation of ["a", "b"])
    api.fill(name, conversationBlock(conversation), saved(15, 60_000))
  const people = ["user:mal", "user:eva"]
  const all = await many(24, (i) => mute(name, people[i % 2] ?? "", query("a")))
  await until(() => held(all) > 16, "both owe")
  expect(await owedBy(name, "user:mal")).toBeGreaterThan(8)
  await limit(name, { readMs: 0 })
  await runDurableObjectAlarm(stubOf(name))
  await until(() => all.some((m) => m.closed), "out")
  const out = all.filter((m) => m.closed).map((m) => m.closed)
  expect(new Set(out)).toEqual(new Set([NOT_READING]))
})

test("what is sent to everyone does not wait for the time to read: three times the limit already takes them out", async () => {
  const name = wiki()
  await limit(name, { maxOwedBytes: 1_000_000, readMs: 60_000 })
  const all = await many(2, () => mute(name, "user:mal"))
  for (let i = 0; i < 2; i++) await pour(name)
  await calm(all)
  expect(all.map((m) => m.closed)).toEqual(["", ""])
  for (let i = 0; i < 2; i++) await pour(name)
  await until(() => all.some((m) => m.closed), "out")
  expect(held(all)).toBeLessThan(5)
})

describe("someone who reads", () => {
  test("with ten tabs coming back together to a cold room, loses none", async () => {
    const name = wiki()
    bigDoc(name)
    api.delayMs = 500
    const tabs = await many(10, () =>
      RawTab.enter(name, "user:ana", `${DOC_QUERY}&${query("a")}`),
    )
    const isIn = (tab: RawTab) =>
      tab.closed || (tab.opened.length && tab.binary.length)
    await until(() => tabs.every(isIn), "all in", 20_000)
    expect(tabs.map((tab) => tab.closed)).toEqual(Array(10).fill(null))
  })

  test("does not lose their place because of the same person's phone, which lost the network", async () => {
    const name = wiki()
    await limit(name, { readMs: 60_000 })
    bigDoc(name)
    const lost = await many(3, () => mute(name, "user:ana", DOC_QUERY))
    await until(() => held(lost) > 8, "the lost ones")
    const computer = await RawTab.enter(name, "user:ana", DOC_QUERY)
    await wait(300)
    expect(computer.binary).toEqual([])
    await limit(name, { readMs: 0 })
    await until(() => computer.binary.length, "its turn")
    expect(computer.closed).toBeNull()
    await until(() => lost.every((m) => m.closed), "the lost ones out")
    expect(lost.map((m) => m.closed)).toEqual(Array(3).fill(NOT_READING))
  })

  test("nor drops because of connections of theirs that have not finished closing", async () => {
    const name = wiki()
    await limit(name, { maxOwedBytes: 1_000_000, readMs: 0 })
    const computer = await RawTab.enter(name, "user:ana", query("a"))
    const lost: Mute[] = []
    for (let i = 0; i < 3; i++) {
      const phone = await mute(name, "user:ana")
      lost.push(phone)
      while (!phone.closed) {
        await pour(name)
        await until(() => hasRead(name, computer), "the computer read")
      }
    }
    expect(held(lost)).toBeGreaterThan(3)
    computer.open("b")
    await wait(1_500)
    expect([computer.closed, computer.opened]).toEqual([null, ["a"]])
    for (const { ws } of lost) ws.close()
    await until(() => computer.opened.length > 1, "its turn")
    expect(computer.closed).toBeNull()
  })

  test("slowly, does not either: four tabs of a large doc, in 7 s", async () => {
    const name = wiki()
    bigDoc(name)
    const tabs = await many(4, () => RawTab.enter(name, "user:ana"))
    for (const tab of tabs) {
      tab.reads = false
      tab.ws.send(opening())
    }
    await wait(7_000)
    for (const tab of tabs) tab.catchUp()
    await until(() => tabs.every((t) => t.closed || t.binary.length), "all in")
    expect(tabs.map((tab) => tab.closed)).toEqual(Array(4).fill(null))
  })
})

describe("someone who receives and does not return the mark", () => {
  const CONVERSATIONS = ["a", "b", "c"]

  /** A tab that asked for more than fits without proving that it reads. */
  async function silent(name: string, person: string) {
    for (const conversation of CONVERSATIONS)
      api.fill(name, conversationBlock(conversation), saved(15, 60_000))
    const tab = await RawTab.enter(name, person)
    tab.reads = false
    for (const conversation of CONVERSATIONS) tab.open(conversation)
    await until(() => tab.opened.length === 2, "two of them")
    return tab
  }

  test("does not wait forever: the room refuses the open and can sleep", async () => {
    const name = wiki()
    await limit(name, { maxWaitMs: 1_500 })
    const tab = await silent(name, "user:ana")
    await until(() => tab.shut(conversationBlock("c")), "turned down")
    expect(tab.shut(conversationBlock("c"))).toMatchObject({ code: "limited" })
    expect([tab.closed, tab.opened]).toEqual([null, ["a", "b"]])
    const canSleep = () =>
      runInDurableObject(
        stubOf(name),
        (o: DurableObject) =>
          (o as unknown as { looking: unknown }).looking === null,
      )
    await until(canSleep, "the room can sleep")

    tab.catchUp()
    tab.open("c")
    await until(() => tab.opened.length === 3, "the last one")
  })

  test("nor gets a place with a made-up mark, or with another person's", async () => {
    const name = wiki()
    const tab = await silent(name, "user:ana")
    const tries = await runInDurableObject(stubOf(name), (o: DurableObject) => {
      const inner = o as unknown as {
        looking: ReturnType<typeof setTimeout>
        mustWait(who: unknown): boolean
      }
      // Once a second the room looks at who waits: what is counted here is only the marks.
      clearTimeout(inner.looking)
      return vi.spyOn(inner, "mustWait")
    })
    const bruno = await RawTab.enter(name, "user:bruno", query("a", "b"))
    await until(() => bruno.opened.length === 2, "bruno reads")
    await bruno.settled()
    tries.mockClear()
    for (let i = 0; i < 200; i++) tab.ws.send(`${MARK}nothing`)
    await tab.settled()
    expect(tries.mock.calls.length).toBeLessThan(5)
    expect(tab.opened).toEqual(["a", "b"])
  })
})
