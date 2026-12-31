import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import {
  type Block,
  conversationBlock,
  DOC,
  type SyncBatch,
} from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import { ConversationTab, Tab } from "./conversation-peer.ts"
import {
  CHAT,
  CHAT_BLOCK,
  type FakeApi,
  inConversation,
  info,
  inside,
  internal,
  limit,
  mockApi,
  savedOf,
  sayAs,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"
import { RawTab } from "./raw-tab.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const ANA = "user:ana"
const MINUTE = 60_000
const OTHER = "other"
const OTHER_BLOCK = conversationBlock(OTHER)

const ring = (name: string) => runDurableObjectAlarm(stubOf(name))
const alarmAt = (name: string) =>
  inside(name, (_, state) => state.storage.getAlarm())

/** Pretends that what was written has already waited this long. */
const age = (name: string, ms: number) =>
  inside(name, (sql) => void sql.exec("UPDATE log SET at = at - ?", ms))

const ids = (name: string, block: Block) =>
  api.log(name, block).map((e) => savedOf(e).id)
const count = (name: string, block: Block) => api.log(name, block).length

/** Each batch that reached the API: from which block, and how long its oldest entry waited. */
function arrivals() {
  const seen: { block: Block; waited: number }[] = []
  const real = api.handle.bind(api)
  api.handle = async (request) => {
    if (request.url.endsWith("/sync")) {
      const { block, entries } = (await request.clone().json()) as SyncBatch
      seen.push({ block, waited: Date.now() - (entries[0]?.at ?? 0) })
    }
    return real(request)
  }
  return seen
}

/** Answers in place of the API to the deliveries of this room's conversation. The others go on. */
function onChat(name: string, reply: () => Response | Promise<Response>) {
  const real = api.handle.bind(api)
  const seen = { posts: 0 }
  api.handle = async (request) => {
    if (!request.url.endsWith("/sync")) return real(request)
    const batch = (await request.clone().json()) as SyncBatch
    if (batch.room !== name || batch.block !== CHAT_BLOCK) return real(request)
    seen.posts++
    return reply()
  }
  return {
    seen,
    stop: () => {
      api.handle = real
    },
  }
}

/** A room already open, with the interval swapped before any block is created. */
async function paced(change: Parameters<typeof limit>[1]) {
  const name = wiki()
  await Tab.open(name, "user:bruno")
  await limit(name, change)
  return name
}

describe("the delivery interval", () => {
  test("belongs to each type of block, and one does not hurry the other", async () => {
    const name = await paced({ docSyncMs: 0, conversationSyncMs: MINUTE })
    const before = Date.now()
    expect((await sayAs(name, "hi")).status).toBe(200)
    expect((await internal(name, "state", { block: DOC })).status).toBe(200)
    await until(() => count(name, DOC), "the doc")
    await until(() => ring(name), "alarm")
    expect(count(name, CHAT_BLOCK)).toBe(0)
    expect(await alarmAt(name)).toBeGreaterThanOrEqual(before + MINUTE)
    await age(name, MINUTE)
    await until(() => ring(name), "alarm")
    expect(count(name, CHAT_BLOCK)).toBe(1)
  })

  test("joins in a single batch what is written within it", async () => {
    const name = await paced({ conversationSyncMs: MINUTE })
    const ana = await ConversationTab.open(name, ANA)
    for (let i = 0; i < 10; i++) {
      ana.post("hi", `m${i}`)
      await ana.posted(`m${i}`)
    }
    expect(api.batches).toEqual([])
    await age(name, MINUTE)
    await until(() => ring(name), "alarm")
    expect(api.batches).toMatchObject([{ from: 1, to: 10, outcome: "stored" }])
  })

  test("also applies to what is written with a batch in flight", async () => {
    const name = await paced({ conversationSyncMs: 400 })
    const ana = await ConversationTab.open(name, ANA)
    let held = true
    const real = api.handle.bind(api)
    api.handle = async (request) => {
      const answer = await real(request)
      while (held && count(name, CHAT_BLOCK)) await wait(5)
      return answer
    }
    const seen = arrivals()
    ana.post("in the first", "1")
    await until(() => count(name, CHAT_BLOCK) === 1, "in flight")
    ana.post("in the next", "2")
    await ana.posted("2")
    held = false
    await until(() => count(name, CHAT_BLOCK) === 2, "the next one")
    expect(seen).toHaveLength(2)
    for (const { waited } of seen) expect(waited).toBeGreaterThanOrEqual(400)
  })

  test.each([0, 50, 500])(
    "of %s ms neither loses nor moves anything, with failures and crashes in between",
    async (ms) => {
      const name = await paced({ docSyncMs: ms, conversationSyncMs: ms })
      let [chat, other] = [
        await ConversationTab.open(name, ANA),
        await ConversationTab.open(name, ANA, {}, OTHER),
      ]
      const moods = ["ok", "drop-ack", "ok", "down"] as const
      const sent: Record<string, string[]> = { [CHAT]: [], [OTHER]: [] }
      for (let i = 0; i < 80; i++) {
        api.sync = moods[Math.floor(i / 10) % moods.length] ?? "ok"
        const tab = i % 3 ? chat : other
        const id = `m${i}`
        tab.post("x".repeat(i), id)
        sent[tab.conversation]?.push(id)
        await wait(i % 7 ? 5 : 40)
        if (i !== 45) continue
        // A room that wakes comes back with the deployed interval: the number changed with entries
        // in the queue.
        await until(() => chat.texts.length + other.texts.length === 46, "in")
        await evictDurableObject(stubOf(name))
        chat = await ConversationTab.open(name, ANA)
        other = await ConversationTab.open(name, ANA, {}, OTHER)
      }
      const outcomes = () => new Set(api.batches.map((b) => b.outcome))
      await until(() => outcomes().has("down"), "a failure")
      api.sync = "ok"
      await until(async () => {
        for (const conversation of [CHAT, OTHER])
          await inConversation(
            name,
            ({ outbox }) => {
              const { retry } = outbox as unknown as { retry: { at: number } }
              retry.at = 0
            },
            conversation,
          )
        await ring(name)
        return count(name, CHAT_BLOCK) + count(name, OTHER_BLOCK) === 80
      }, "all delivered")
      for (const [conversation, block] of [
        [CHAT, CHAT_BLOCK],
        [OTHER, OTHER_BLOCK],
      ] as const) {
        expect(ids(name, block)).toEqual(sent[conversation])
        const seqs = api.log(name, block).map((e) => e.seq)
        expect(seqs).toEqual(seqs.map((_, i) => i + 1))
        await until(async () => !(await info(name, block)).pending, "known")
        expect((await info(name, block)).stopped).toBeNull()
      }
      expect(outcomes()).toEqual(new Set(["stored", "down"]))
    },
  )
})

describe("a block that does not move", () => {
  test("with a slow API does not delay the others, and its delivery ends later", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const other = await ConversationTab.open(name, ANA, {}, OTHER)
    let held = true
    const slow = onChat(name, async () => {
      while (held) await wait(5)
      return Response.json({ outcome: "stored", last: 1 })
    })
    chat.post("slow", "c1")
    await until(() => slow.seen.posts, "in flight")
    for (let i = 1; i <= 3; i++) {
      other.post("quick", `o${i}`)
      await until(() => count(name, OTHER_BLOCK) === i, `other ${i}`)
    }
    expect(await info(name, CHAT_BLOCK)).toMatchObject({
      ...{ acked: 0, pending: 1, attempts: 0 },
    })
    expect(slow.seen.posts).toBe(1)
    held = false
    const done = async () => (await info(name, CHAT_BLOCK)).acked === 1
    await until(done, "the slow one")
  })

  test("stopped by the API does not stop the others, and comes back by itself when asked", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    const other = await ConversationTab.open(name, ANA, {}, OTHER)
    const refused = onChat(name, () =>
      Response.json({ outcome: "diverged", last: 0 }),
    )
    chat.post("refused", "c1")
    const stopped = async (block: Block) => (await info(name, block)).stopped
    await until(() => stopped(CHAT_BLOCK), "stopped")
    for (let i = 1; i <= 3; i++) {
      chat.post("waiting", `c${i + 1}`)
      other.post("continue", `o${i}`)
      await until(() => count(name, OTHER_BLOCK) === i, `other ${i}`)
    }
    expect([await stopped(OTHER_BLOCK), refused.seen.posts]).toEqual([null, 1])
    refused.stop()

    await internal(name, "resume", { block: OTHER_BLOCK })
    await wait(200)
    expect(await stopped(CHAT_BLOCK)).not.toBeNull()
    await internal(name, "resume", { block: CHAT_BLOCK })
    await until(() => count(name, CHAT_BLOCK) === 4, "resumed")
    expect(ids(name, CHAT_BLOCK)).toEqual(["c1", "c2", "c3", "c4"])
  })

  test("does not fall behind: with a slow API and many due, the one that waited longest goes first", async () => {
    const name = wiki()
    const ana = await RawTab.enter(name, ANA)
    const [first, later] = [
      ["c0", "c1", "c2", "c3"],
      ["c4", "c5", "c6", "c7", "c8", "c9"],
    ]
    const all = [...first, ...later, OTHER]
    for (const conversation of all) ana.open(conversation)
    await until(() => ana.opened.length === all.length, "open")
    // Made here and not in the request: the test cannot resolve a promise of the room.
    const gates = all.map(() => Promise.withResolvers<void>())
    const asked: Block[] = []
    const real = api.handle.bind(api)
    api.handle = async (request) => {
      if (request.url.endsWith("/sync")) {
        const { block } = (await request.clone().json()) as SyncBatch
        await gates[asked.push(block) - 1]?.promise
      }
      return real(request)
    }
    const post = async (conversation: string) => {
      const id = ana.post(conversation, "x")
      const isIn = () => ana.of("posted").some((f) => f.id === id)
      await until(isIn, `posted in ${conversation}`)
    }
    // As many as the room delivers at once: whoever comes next waits for one of them.
    for (const conversation of first) await post(conversation)
    await until(() => asked.length === first.length, "all under way")
    await post(OTHER)
    for (const conversation of later) await post(conversation)
    await age(name, MINUTE)
    gates[0]?.resolve()
    await until(() => asked.length > first.length, "the next one")
    expect(asked[first.length]).toBe(OTHER_BLOCK)
    for (const { resolve } of gates) resolve()
    const isIn = (conversation: string) =>
      count(name, conversationBlock(conversation))
    await until(() => all.every(isIn), "all")
    expect(ana.closed).toBeNull()
  })

  test("with the API down is the only one that waits, and the room's doc goes on", async () => {
    const name = wiki()
    const chat = await ConversationTab.open(name, ANA)
    onChat(name, () => new Response("", { status: 503 }))
    chat.post("stuck", "c1")
    const failures = async () => (await info(name, CHAT_BLOCK)).attempts
    await until(failures, "a failure")
    // Its next try is half a minute away or more: the doc cannot go along with it.
    await inConversation(name, ({ outbox }) => {
      const { retry } = outbox as unknown as { retry: object }
      Object.assign(retry, { attempts: 20, at: 0 })
    })
    await until(() => ring(name), "alarm")
    expect((await internal(name, "state", { block: DOC })).status).toBe(200)
    await until(() => count(name, DOC), "the doc")
    await until(async () => !(await info(name, DOC)).pending, "known")
    expect(await info(name, DOC)).toMatchObject({ attempts: 0 })
    expect(await info(name, CHAT_BLOCK)).toMatchObject({ pending: 1 })
  })
})
