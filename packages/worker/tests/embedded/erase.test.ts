import { Close, DOC } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Archive } from "../../src/archive/archive.ts"
import { ConversationTab, stateOf } from "../conversation-peer.ts"
import { DocPeer, roomText } from "../doc-peer.ts"
import {
  CHAT_BLOCK,
  callRelay,
  expire,
  info,
  internal,
  mockApi,
  room,
  ticket,
  refusal as turnedAway,
  until,
} from "../harness.ts"
import { delivered, keptOf } from "./shelf.ts"

beforeEach(() => {
  mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const ANA = "user:ana"

async function erase(name: string, block?: string) {
  const res = await internal(name, "erase", { at: Date.now(), block })
  return { status: res.status, body: (await res.json()) as object }
}

/** A room with a doc and a conversation, both already in the archive. */
async function lived() {
  const name = room()
  const doc = await DocPeer.join(name)
  doc.type("hi")
  await doc.saved()
  const ana = await ConversationTab.open(name, ANA)
  ana.post("one", "m1")
  await ana.posted("m1")
  await Promise.all([delivered(name), delivered(name, DOC)])
  return { name, ana, doc }
}

/** The archive does what was asked, and its answer waits for the test. */
function holdErase() {
  const real = Archive.prototype.erase
  const { promise, resolve } = Promise.withResolvers<void>()
  const held = { done: 0, release: resolve }
  const slow = async function (this: Archive, ...args: [number]) {
    real.apply(this, args)
    held.done++
    await promise
  }
  vi.spyOn(Archive.prototype, "erase").mockImplementation(
    slow as unknown as typeof real,
  )
  return held
}

describe("deleting a block", () => {
  test("closes the conversation for everyone, removes it from the archive, and it does not come back", async () => {
    const { name, ana, doc } = await lived()
    expect(await erase(name, CHAT_BLOCK)).toEqual({
      ...{ status: 200, body: { closed: 1 } },
    })
    await until(() => ana.isShut, "shut")
    expect(ana.of("shut")).toMatchObject([{ code: "not_found" }])
    expect(await keptOf(name)).toMatchObject({
      ...{ last: 0, rows: [], gone: { outcome: "gone" } },
    })
    expect((await ConversationTab.open(name, "user:bruno")).isShut).toBe(true)
    expect(
      await (await internal(name, "state", { block: CHAT_BLOCK })).json(),
    ).toEqual({ code: "not_found" })
    expect([doc.closed, await roomText(name)]).toEqual([null, "hi"])
  })

  test("with an entry on its way, the entry does not bring it back", async () => {
    const { name, ana } = await lived()
    const held = holdErase()
    const asked = erase(name, CHAT_BLOCK)
    await until(() => held.done, "erased in the archive")
    ana.post("too late", "m2")
    await until(() => ana.isShut, "the room erased it by itself")
    held.release()
    expect((await asked).status).toBe(200)
    expect(await keptOf(name)).toMatchObject({ last: 0, rows: [] })
    expect((await info(name)).blocks).not.toHaveProperty(CHAT_BLOCK)
  })
})

describe("deleting the room", () => {
  test("takes everyone out, removes it from the archive, and nothing is created again with the same name", async () => {
    const { name, ana, doc } = await lived()
    expect(await erase(name)).toEqual({ status: 200, body: { closed: 2 } })
    for (const { code } of [await ana.out(), await doc.out()])
      expect(code).toBe(Close.kicked)
    for (const block of [DOC, CHAT_BLOCK] as const)
      expect(await keptOf(name, block)).toMatchObject({
        ...{ last: 0, rows: [], gone: { room: true } },
      })
    const later = { iat: Date.now() + 5 }
    expect((await ConversationTab.open(name, ANA, later)).isShut).toBe(true)
  })

  test("with a delivery under way, the room deletes itself, and the call ends well", async () => {
    const { name, ana } = await lived()
    const held = holdErase()
    const asked = erase(name)
    await until(() => held.done, "erased in the archive")
    ana.post("too late", "m2")
    expect(await ana.out()).toMatchObject({ code: Close.kicked })
    held.release()
    expect((await asked).status).toBe(200)
    expect(await keptOf(name)).toMatchObject({ last: 0, rows: [] })
  })

  test("when cold, removes it from the archive too", async () => {
    const { name, ana, doc } = await lived()
    ana.ws.close(1000)
    doc.leave()
    await until(async () => (await expire(name)).expired, "cold")
    expect((await erase(name)).status).toBe(200)
    expect((await keptOf(name)).gone).toMatchObject({ room: true })
  })
})

test.each([
  ["the room", undefined],
  ["a block", CHAT_BLOCK],
])(
  "if the archive fails, %s stays whole, and the call can be repeated",
  async (_, block) => {
    const { name, ana } = await lived()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const broken = vi.spyOn(Archive.prototype, "erase")
    broken.mockImplementation(() => {
      throw new Error("debug fault")
    })
    expect(await erase(name, block)).toEqual({
      ...{ status: 503, body: { code: "unavailable" } },
    })
    expect(error.mock.calls.map(([line]) => JSON.parse(line))).toMatchObject([
      { ev: "call-failed", action: "erase", error: "Error: debug fault" },
    ])
    expect([ana.closed, ana.isShut]).toEqual([null, false])
    expect((await stateOf(name)).messages).toHaveLength(1)
    expect((await keptOf(name)).last).toBe(1)
    broken.mockRestore()
    expect((await erase(name, block)).status).toBe(200)
    expect((await keptOf(name)).last).toBe(0)
  },
)

test("a kick deletes nothing", async () => {
  const { name, ana } = await lived()
  const kick = { who: ["*"], rooms: [name], at: Date.now() }
  expect((await callRelay("kick", kick)).status).toBe(200)
  await ana.out()
  const later = await ticket(name, ANA, { iat: Date.now() + 5 })
  expect(await turnedAway(name, later)).toBeNull()
  expect(await keptOf(name)).toMatchObject({ last: 1, gone: null })
})
