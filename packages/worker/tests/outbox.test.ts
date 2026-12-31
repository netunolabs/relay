import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test"
import type { LogEntry, SyncBatch } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import type { Upstream } from "../src/upstream/index.ts"
import { Remote } from "../src/upstream/remote.ts"
import {
  CHAT_BLOCK,
  env,
  expire,
  type FakeApi,
  inConversation,
  info,
  inside,
  mockApi,
  Peer,
  room,
  sayAs,
  stubOf,
  until,
  wait,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})

const author = { sub: "user:ana" }

/** The live room now signs with this secret. */
const signWith = (name: string, secret: string) =>
  runInDurableObject(stubOf(name), (o: DurableObject) => {
    const { host } = o as unknown as { host: { upstream: () => Upstream } }
    host.upstream = () => new Remote(name, env.CALLBACK_URL, secret)
  })

const ring = (name: string) => runDurableObjectAlarm(stubOf(name))
const alarmAt = (name: string) =>
  inside(name, (_, state) => state.storage.getAlarm())
const batches = (name: string) => api.batches.filter((b) => b.room === name)
const seqs = (name: string) => api.log(name).map((e) => e.seq)

/** Ends the wait of the last failure and tries again now. */
async function retry(name: string) {
  await inConversation(name, ({ outbox }) => {
    const { retry } = outbox as unknown as { retry: { at: number } }
    retry.at = 0
  })
  await until(() => ring(name), "alarm")
}

const failed = (name: string, times = 1) =>
  until(async () => (await info(name)).attempts >= times, `failure ${times}`)
const delivered = (name: string) =>
  until(async () => {
    const { seq, pending } = await info(name)
    return seq > 0 && pending === 0
  }, "delivered")

/** The batches of this room go through the test's hands. Those of other tests go straight on. */
function onSync(
  name: string,
  reply: (real: () => Promise<Response>) => Response | Promise<Response>,
) {
  const real = api.handle.bind(api)
  const seen = {
    posts: 0,
    stop() {
      api.handle = real
    },
  }
  api.handle = async (request) => {
    if (!request.url.endsWith("/sync")) return real(request)
    const batch = (await request.clone().json()) as SyncBatch
    if (batch.room !== name) return real(request)
    seen.posts++
    return reply(() => real(request))
  }
  return seen
}

describe("the delivery", () => {
  test("with the API down keeps everything, and later delivers in order", async () => {
    const name = room()
    api.sync = "down"
    const ana = await Peer.open(name, "user:ana")
    ana.say("one")
    await ana.heard("one")
    expect((await sayAs(name, "two")).status).toBe(200)
    await failed(name)
    expect(api.log(name)).toEqual([])
    const isSet = async () => ((await alarmAt(name)) ?? 0) > Date.now()
    await until(isSet, "the next try")
    api.sync = "ok"
    ana.say("more")
    await delivered(name)
    expect(api.texts(name)).toEqual(["one", "two", "more"])
    expect(api.log(name)).toMatchObject([
      { seq: 1, kind: "message", actor: "user:ana", by: null, binds: null },
      { seq: 2, kind: "message", actor: "agent:writer", by: "user:ana" },
      { seq: 3, kind: "message", actor: "user:ana", by: null },
    ])
    expect((await info(name)).attempts).toBe(0)
  })

  test("sending again is harmless when the answer is lost", async () => {
    const name = room()
    api.sync = "drop-ack"
    const ana = await Peer.open(name, "user:ana")
    ana.say("one")
    ana.say("time")
    await failed(name)
    const stored = api.log(name).length
    expect(stored).toBeGreaterThan(0)
    expect((await info(name)).acked).toBe(0)
    api.sync = "ok"
    await delivered(name)
    expect(batches(name).at(-1)).toMatchObject({ from: 1, outcome: "stored" })
    expect(seqs(name)).toEqual([1, 2])
    expect(api.texts(name)).toEqual(["one", "time"])
  })

  test("goes back when the API says that entries are missing", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    for (const letter of "abcdef") ana.say(letter)
    await ana.heard("f")
    await delivered(name)
    api.fill(name, CHAT_BLOCK, api.log(name).slice(0, 3))
    ana.say("g")
    await until(
      () => batches(name).some((b) => b.outcome === "gap"),
      "gap reported",
    )
    await delivered(name)
    expect(batches(name).at(-1)).toMatchObject({ from: 4, to: 7 })
    expect(seqs(name)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(api.texts(name).join("")).toBe("abcdefg")
  })

  test("goes in batches of up to 500 entries or 1 MB, and a larger entry goes alone", async () => {
    const name = room()
    await Peer.open(name, "user:ana")
    const big = [400_000, 400_000, 400_000, 1_200_000, 1]
    const sizes = [...Array<number>(1_100).fill(1), ...big]
    await inConversation(name, (conversation) => {
      for (const size of sizes)
        conversation.append("line", author, "x".repeat(size))
    })
    await delivered(name)
    expect(batches(name).map((b) => [b.from, b.to])).toEqual([
      [1, 500],
      [501, 1_000],
      [1_001, 1_102],
      [1_103, 1_103],
      [1_104, 1_104],
      [1_105, 1_105],
    ])
    expect(seqs(name)).toHaveLength(sizes.length)
  })

  test("goes out one at a time: whoever asks for another waits for the one in flight", async () => {
    const name = room()
    const { promise, resolve } = Promise.withResolvers<void>()
    const sync = onSync(name, async (real) => {
      const answer = await real()
      await promise
      return answer
    })
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    await until(() => sync.posts, "in flight")
    const asked = expire(name)
    await wait(100)
    resolve()
    expect(await asked).toEqual({ expired: false, pending: 0 })
    expect(sync.posts).toBe(1)
  })

  test("does not leave a gap when an entry cannot be written", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await inConversation(name, (conversation) =>
      expect(() =>
        conversation.append("line", author, "x".repeat(17e6)),
      ).toThrow(),
    )
    ana.say("hi")
    await delivered(name)
    expect(seqs(name)).toEqual([1])
  })
})

describe("a room that came back from an older copy", () => {
  const BIG = "x".repeat(999_900)

  /**
   * The API is at entry 10. The room has the same up to 8, remembers only the confirmation of 5,
   * and wrote its own 9 and 10, each large enough for a batch.
   */
  async function rewound(rows: (theirs: LogEntry[]) => LogEntry[]) {
    const name = room()
    const ana = await Peer.open(name, author.sub)
    for (let i = 1; i <= 8; i++) ana.say(`${i}`)
    await ana.heard("8")
    await delivered(name)
    const last = api.log(name).at(-1) as LogEntry
    const theirs = [9, 10].map((seq) => ({ ...last, seq, data: btoa(BIG) }))
    api.fill(name, CHAT_BLOCK, [...api.log(name), ...theirs])
    await inside(name, (sql) => {
      const { n } = sql.exec<{ n: number }>("SELECT n FROM blocks").one()
      const back = "UPDATE meta SET v = json_set(v, '$[3]', 5) WHERE k = ?"
      sql.exec(back, `${n}.spent`)
      for (const { seq, kind, actor, at } of rows(theirs))
        sql.exec(
          "INSERT INTO log (id, kind, actor, at, data) VALUES (?, ?, ?, ?, ?)",
          n * 2 ** 32 + seq,
          ...[kind, actor, at],
          new TextEncoder().encode(BIG).buffer as ArrayBuffer,
        )
    })
    api.batches.length = 0
    await evictDurableObject(stubOf(name))
    expect(await info(name)).toMatchObject({ acked: 5, seq: 10 })
    await until(() => ring(name), "alarm")
    return name
  }
  const sent = (name: string) =>
    batches(name).map((b) => [b.from, b.to, b.outcome])

  test("does not take as delivered what the API never saw: sends it, and stops on the refusal", async () => {
    const name = await rewound((theirs) => theirs.map((e) => ({ ...e, at: 1 })))
    const { stopped } = await until(async () => {
      const now = await info(name)
      return now.stopped || !now.pending ? now : null
    }, "an end")
    expect(sent(name)).toEqual([
      [6, 8, "stored"],
      [9, 9, "diverged"],
    ])
    expect(stopped?.detail).toContain("other entries under the same numbers")
    expect(await info(name)).toMatchObject({ acked: 8, pending: 2 })
    expect(api.log(name).slice(8)).toMatchObject([{ seq: 9 }, { seq: 10 }])
    expect(api.log(name).some((e) => e.at === 1)).toBe(false)
  })

  test("if they are the same entries, sends again and goes on", async () => {
    const name = await rewound((theirs) => theirs)
    await delivered(name)
    expect(sent(name)).toEqual([
      [6, 8, "stored"],
      [9, 9, "stored"],
      [10, 10, "stored"],
    ])
    expect(await info(name)).toMatchObject({ acked: 10, stopped: null })
    expect(seqs(name)).toHaveLength(10)
  })
})

describe("an answer that does not confirm", () => {
  test.each([
    "",
    "{}",
    "null",
    '{"outcome":"stored","last":"9"}',
    '{"outcome":"stored","last":-1}',
    '{"outcome":"stored","last":0}',
    '{"outcome":"stored","last":1.5}',
    '{"outcome":"ok","last":9}',
    '{"outcome":"gone"}',
    '{"outcome":"gone","at":1766400000}',
  ])("%j does not move the cursor or trap the room in a loop", async (body) => {
    const name = room()
    const sync = onSync(name, () => new Response(body))
    const ana = await Peer.open(name, "user:ana")
    ana.say("x")
    await until(() => sync.posts, "tried")
    await wait(150)
    expect(sync.posts).toBeLessThan(3)
    expect(await info(name)).toMatchObject({
      seq: 1,
      acked: 0,
      stopped: null,
      connections: 1,
    })
    sync.stop()
    expect((await expire(name)).pending).toBe(0)
    expect(await info(name)).toMatchObject({ seq: 1, acked: 1, attempts: 0 })
  })

  test.each([201, 401, 404, 500])(
    "with status %i is not valid, even with the right body",
    async (status) => {
      const name = room()
      const stored = { outcome: "stored", last: 1 }
      onSync(name, () => Response.json(stored, { status }))
      const ana = await Peer.open(name, "user:ana")
      ana.say("x")
      await failed(name)
      expect(await info(name)).toMatchObject({ acked: 0, stopped: null })
    },
  )

  test("does not stop with 401: insists, and delivers when the secret is valid again", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    await signWith(name, "other-secret")
    ana.say("hi")
    for (let i = 1; i <= 4; i++) {
      await failed(name, i)
      expect(await info(name)).toMatchObject({ stopped: null, acked: 0 })
      await until(() => alarmAt(name), "the next try")
      if (i === 4) await signWith(name, env.CALLBACK_SECRET)
      await retry(name)
    }
    await delivered(name)
    expect(api.texts(name)).toEqual(["hi"])
    expect([(await info(name)).attempts, ana.closed]).toEqual([0, null])
  })
})
