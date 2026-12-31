import { runDurableObjectAlarm } from "cloudflare:test"
import { Close, conversationBlock, DOC } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { Meter } from "../src/room/meter.ts"
import {
  CHAT,
  CHAT_BLOCK,
  type FakeApi,
  infoOf,
  internal,
  limit,
  mockApi,
  refusal,
  StoppedMeter,
  stubOf,
  ticket,
  tweak,
  tweakConversation,
  until,
  wiki,
} from "./harness.ts"
import { opening, RawTab, saved } from "./raw-tab.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const ANA = "user:ana"
const NOT_READING = { code: Close.limited, reason: "not reading" }
const TOO_MANY = { code: Close.limited, reason: "too many bytes" }
const MB = 1_000_000

/** A room whose conversation opens with this many messages of 60 thousand characters. */
function heavy(messages = 15): string {
  const name = wiki()
  api.fill(name, CHAT_BLOCK, saved(messages, 60_000))
  return name
}

/** A connection that has already opened the conversation once, and returns no mark. */
async function stuck(name: string) {
  const tab = await RawTab.enter(name, ANA)
  tab.reads = false
  tab.open(CHAT)
  await until(() => tab.opened.length, "open")
  return tab
}

/** Opens and closes, without waiting for anything. */
function loop(tab: RawTab, times: number) {
  for (let i = 0; i < times; i++) {
    tab.close(CHAT_BLOCK)
    tab.open(CHAT)
  }
}

/** The burst of the real pace, and no message limit: what is measured here is the volume. */
const paced = (name: string) =>
  tweak(name, {
    meter: new StoppedMeter({ messages: 100_000, bytes: 100_000 }),
  })

describe("opening and closing in a loop without reading", () => {
  test("does not fill the memory of the room: the open waits, and only one comes when the mark returns", async () => {
    const name = heavy()
    const ana = await stuck(name)
    const each = ana.received
    expect(each).toBeGreaterThan(0.9 * MB)
    loop(ana, 50)
    await until(() => ana.opened.length === 2, "one more")
    await ana.settled()
    expect(ana.opened).toHaveLength(2)
    expect(ana.received).toBeLessThan(2 * each + 50_000)

    ana.catchUp()
    await until(() => ana.opened.length === 3, "the one that waited")
    await ana.settled()
    expect(ana.opened).toHaveLength(3)
    expect(ana.closed).toBeNull()
  })

  test("someone who gives up while waiting does not receive it later", async () => {
    const name = heavy()
    const ana = await stuck(name)
    loop(ana, 5)
    ana.close(CHAT_BLOCK)
    await ana.settled()
    ana.catchUp()
    await ana.settled()
    expect(ana.opened).toHaveLength(2)
    expect((await infoOf(name)).blocks[CHAT_BLOCK]?.members).toBe(0)
  })

  test("one that waits does not sleep midway: the sweep does not take its conversation", async () => {
    const name = heavy()
    api.fill(name, conversationBlock("old"), saved(1))
    const ana = await stuck(name)
    loop(ana, 1)
    await until(() => ana.opened.length === 2, "behind")
    ana.open("old")
    const loaded = async () =>
      (await infoOf(name)).blocks["conversation:old"]?.loaded === true
    await until(loaded, "loaded")
    await tweakConversation(name, { lastAt: 0 }, "old")
    await runDurableObjectAlarm(stubOf(name))
    expect(await loaded()).toBe(true)
    ana.catchUp()
    await until(() => ana.opened.at(-1) === "old", "open")
    expect(ana.of("shut")).toEqual([])
  })

  test.each([
    ["few connections", 12, 15],
    ["many connections", 20, 7],
  ])(
    "beyond 8 MB they already had time to read, with %s: the person goes, and whoever reads stays",
    async (_, count, messages) => {
      const name = heavy(messages)
      await limit(name, { readMs: 0 })
      const bruno = await RawTab.enter(
        name,
        "user:bruno",
        `conversation=${CHAT}`,
      )
      const tabs: RawTab[] = []
      const held = () =>
        tabs.reduce((sum, tab) => sum + (tab.closed ? 0 : tab.received), 0)
      let most = 0
      for (let i = 0; i < count; i++) {
        const tab = await RawTab.enter(name, ANA)
        tabs.push(tab)
        if (tab.closed) break
        tab.reads = false
        tab.open(CHAT)
        await until(() => tab.closed || tab.opened.length, "open")
        most = Math.max(most, held())
      }
      for (const tab of tabs) {
        if (!tab.closed) loop(tab, 3)
        await until(() => tab.closed || tab.opened.length > 1, "behind")
        most = Math.max(most, held())
      }
      const out = tabs.filter((tab) => tab.closed)
      expect(out.length).toBeGreaterThan(0)
      expect(out.map((tab) => tab.closed)).toEqual(out.map(() => NOT_READING))
      expect(most).toBeGreaterThan(5 * MB)
      expect(most).toBeLessThan(11 * MB)
      bruno.post(CHAT, "here", "b")
      await until(() => bruno.of("posted").length, "posted")
      expect(bruno.closed).toBeNull()
    },
  )
})

test("someone who reads opens and closes as often as they like, until their volume runs out", async () => {
  const name = heavy()
  const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
  await until(() => ana.opened.length === 1, "open")
  await paced(name)
  const again = async () => {
    const before = ana.opened.length
    loop(ana, 1)
    await until(() => ana.closed || ana.opened.length > before, "again")
  }
  for (let i = 0; i < 40; i++) await again()
  expect([ana.closed, ana.opened.length]).toEqual([null, 41])
  // Ten percent of each open: the 8 MB of the burst pay for about ninety.
  while (!ana.closed && ana.opened.length < 300) await again()
  expect(ana.closed).toEqual(TOO_MANY)
  expect(ana.opened.length).toBeGreaterThan(80)
  expect(ana.opened.length).toBeLessThan(200)
})

describe("each load a person asks the API for comes out of their volume", () => {
  test("new names in a loop stop before two hundred requests, and only that person goes", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA)
    const bruno = await RawTab.enter(name, "user:bruno")
    await paced(name)
    for (let i = 0; !ana.closed && i < 400; i++) {
      ana.open(`c${i}`)
      await until(() => ana.closed || ana.opened.length > i, "open")
      if (!ana.closed) ana.close(conversationBlock(`c${i}`))
    }
    expect(await ana.out()).toEqual(TOO_MANY)
    const asked = api.asked.filter((a) => a.room === name).length
    expect(asked).toBeGreaterThan(150)
    expect(asked).toBeLessThan(250)
    bruno.open(CHAT)
    await until(() => bruno.opened.length, "bruno opens")
  })

  test("and so do the ones that fail", async () => {
    const name = wiki()
    api.state = "down"
    const ana = await RawTab.enter(name, ANA)
    await paced(name)
    for (let i = 0; !ana.closed && i < 400; i++) {
      if (i % 10) ana.open(`c${i}`)
      else ana.ws.send(opening(i))
      await until(() => ana.closed || ana.of("shut").length > i, "shut")
    }
    expect(await ana.out()).toEqual(TOO_MANY)
    const asked = api.asked.filter((a) => a.room === name)
    expect(asked.length).toBeGreaterThan(100)
    expect(asked.length).toBeLessThan(250)
    expect(asked.some((a) => a.block === DOC)).toBe(true)
  })

  test("and new names in the URL: whoever owes does not enter again, and the ticket is still good", async () => {
    const name = wiki()
    const bruno = await RawTab.enter(name, "user:bruno")
    await paced(name)
    const linkOf = (i: number) =>
      Array.from({ length: 16 }, (_, j) => `conversation=c${i}-${j}`).join("&")
    let ana = await RawTab.enter(name, ANA, linkOf(0))
    for (let i = 1; !ana.closed && i < 28; i++) {
      await until(() => ana.opened.length === 16, "open")
      ana.ws.close(1000)
      ana = await RawTab.enter(name, ANA, linkOf(i))
    }
    expect(await ana.out()).toEqual(TOO_MANY)
    expect(ana.opened).toEqual([])
    const asked = api.asked.filter((a) => a.room === name).length
    expect(asked).toBeGreaterThan(150)
    expect(asked).toBeLessThan(250)
    expect(bruno.closed).toBeNull()

    const again = await ticket(name, ANA)
    expect(await refusal(name, again)).toEqual(TOO_MANY)
    await tweak(name, { meter: new Meter({ messages: 60, bytes: 100_000 }) })
    expect(await refusal(name, again)).toBeNull()
  })

  test("but not opening what is already in the room, nor a request from the API", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA, `conversation=${CHAT}`)
    await until(() => ana.opened.length, "open")
    await paced(name)
    for (let i = 0; i < 200; i++) loop(ana, 1)
    await until(() => ana.opened.length === 201, "two hundred more")
    for (let i = 0; i < 20; i++) {
      const res = await internal(name, "state", {
        block: conversationBlock(`x${i}`),
      })
      expect(res.status).toBe(200)
      await res.text()
    }
    expect(ana.closed).toBeNull()
    expect(await refusal(name, await ticket(name, ANA))).toBeNull()
  })
})
