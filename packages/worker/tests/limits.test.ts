import { runInDurableObject } from "cloudflare:test"
import { Close, SUBPROTOCOL } from "@netunolabs/relay-contract"
import { beforeEach, describe, expect, test } from "vitest"
import relay from "../src/index.ts"
import type { Badge } from "../src/room/door.ts"
import type { Meter, Rates } from "../src/room/meter.ts"
import {
  env,
  inside,
  mockApi,
  Peer,
  refusal,
  room,
  stubOf,
  ticket,
  until,
} from "./harness.ts"

beforeEach(() => {
  mockApi()
})

const PER_PERSON = 20
const BURST = 300

const reach = <T>(name: string, work: (o: never) => T): Promise<T> =>
  runInDurableObject(stubOf(name), (o: DurableObject) =>
    work(o as never),
  ) as Promise<T>

const PRODUCT: Rates = { messages: 60, bytes: 100_000 }

// On a busy machine the balance comes back faster than the messages arrive: the test holds the
// bucket's clock.
async function stopClock(name: string, rates: Partial<Rates> = {}) {
  const clock = { now: Date.now() + 1_000, asked: 0 }
  type Target = { meter: { rates: Rates; take: Meter["take"] } }
  await reach(name, ({ meter }: Target) => {
    const take = meter.take.bind(meter)
    meter.rates = { ...PRODUCT, ...rates }
    meter.take = (person, bytes) => {
      clock.asked++
      return take(person, bytes, clock.now)
    }
  })
  const arrived = (count: number) =>
    until(() => clock.asked >= count, `${count} arrived`, 15_000)
  return { clock, arrived }
}

const stateOf = (name: string, actor: string): Promise<unknown> =>
  inside(name, (_, state) => {
    const [ws] = state.getWebSockets(actor)
    const who = ws?.deserializeAttachment() as Badge | undefined
    return JSON.parse(who?.state ?? "null")
  })

const spam = (p: Peer, times: number) => {
  for (let i = 1; i <= times; i++) p.here(i)
}

describe("connections per person in the same room", () => {
  const TOO_MANY = { code: Close.limited, reason: "too many connections" }

  test("the 21st is refused without spending the ticket, the 20 stay and another person enters", async () => {
    const name = room()
    const first = await Peer.open(name, "user:ana")
    const rest: Peer[] = []
    while (rest.length < PER_PERSON - 1)
      rest.push(await Peer.open(name, "user:ana"))
    const extra = await ticket(name, "user:ana")
    expect(await refusal(name, extra)).toEqual(TOO_MANY)
    expect([first, ...rest].filter((p) => p.closed)).toEqual([])
    expect(await refusal(name, await ticket(name, "user:bruno"))).toBeNull()
    first.ws.close(1000)
    await first.out()
    expect(await refusal(name, extra)).toBeNull()
  })

  test("arriving all together, only 20 enter", async () => {
    const name = room()
    const tickets = Array.from({ length: 26 }, () => ticket(name, "user:ana"))
    const answers = await Promise.all(
      (await Promise.all(tickets)).map((t) => refusal(name, t)),
    )
    expect(answers.filter((a) => a === null)).toHaveLength(PER_PERSON)
    expect(answers.filter(Boolean)).toEqual(Array(6).fill(TOO_MANY))
  })

  test("an agent spends those of the person it acts for, and not those of another person", async () => {
    const name = room()
    for (let i = 0; i < PER_PERSON / 2; i++) {
      await Peer.open(name, "user:ana")
      await Peer.open(name, "agent:writer")
    }
    const agent = await ticket(name, "agent:writer")
    expect(await refusal(name, agent)).toEqual(TOO_MANY)
    const other = { by: "user:bruno" }
    expect((await Peer.open(name, "agent:writer", other)).closed).toBeNull()
  })
})

describe("attempts to enter", () => {
  const TOO_MANY = { code: Close.limited, reason: "too many attempts" }

  test("a spent ticket repeated in a loop stops at the Worker, without closing the door to another person", async () => {
    const name = room()
    const token = await ticket(name, "user:ana")
    const first = await Peer.open(name, "user:ana")
    expect(await refusal(name, token)).toBeNull()
    const used = { code: Close.bad_ticket, reason: "ticket already used" }
    // The counter is per fixed window: the loop may fall in two, and only after 60 has one of them
    // surely gone over 30.
    let tries = 0
    let answer = await refusal(name, token)
    for (; tries < 62 && answer?.reason !== TOO_MANY.reason; tries++) {
      expect(answer).toEqual(used)
      answer = await refusal(name, token)
    }
    expect(answer).toEqual(TOO_MANY)
    expect(tries).toBeGreaterThan(20)
    expect(first.closed).toBeNull()
    expect(await refusal(name, await ticket(name, "user:bruno"))).toBeNull()
    expect(await refusal(room(), token)).toEqual({
      code: Close.bad_ticket,
      reason: "ticket",
    })
    const other = room()
    expect(await refusal(other, await ticket(other, "user:ana"))).toBeNull()
  })

  test("count per person and room, including those of the agent, and do not wake the room", async () => {
    const name = room()
    const keys: string[] = []
    const ADMISSIONS = {
      limit: async ({ key }: RateLimitOptions) => {
        keys.push(key)
        return { success: false }
      },
    }
    for (const actor of ["user:ana", "agent:writer"]) {
      const token = await ticket(name, actor)
      const request = new Request(`https://relay.test/rooms/${name}`, {
        headers: {
          upgrade: "websocket",
          "sec-websocket-protocol": `${SUBPROTOCOL}, ${token}`,
        },
      })
      type Incoming = Parameters<typeof relay.fetch>[0]
      const { webSocket } = await relay.fetch(request as Incoming, {
        ...env,
        ADMISSIONS,
      })
      const { promise, resolve } = Promise.withResolvers<object>()
      webSocket?.addEventListener("close", ({ code, reason }) =>
        resolve({ code, reason }),
      )
      webSocket?.accept()
      expect(await promise).toEqual(TOO_MANY)
    }
    expect(keys).toEqual(Array(2).fill(`user:ana ${name}`))
    const tables = "SELECT 1 FROM sqlite_master WHERE name = 'meta'"
    expect(await inside(name, (sql) => sql.exec(tables).toArray())).toEqual([])
  })
})

describe("messages per second", () => {
  const TOO_MANY = { code: Close.limited, reason: "too many messages" }

  test("past the burst, presence is ignored without closing, and passes again right after", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const { clock, arrived } = await stopClock(name)
    spam(ana, BURST + 20)
    await arrived(BURST + 20)
    expect(await stateOf(name, "user:ana")).toBe(BURST)
    clock.now += 20
    ana.here("later")
    await until(
      async () => (await stateOf(name, "user:ana")) === "later",
      "the next one goes through",
    )
    expect(ana.closed).toBeNull()
  })

  test("message 301 closes with 4429, the 300 stay, and whoever was there does not feel it", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    await stopClock(name)
    for (let i = 0; i < BURST + 20; i++) ana.say("x")
    expect(await ana.out()).toEqual(TOO_MANY)
    bruno.say("hi")
    await bruno.heard("hi")
    expect(bruno.texts.filter((t) => t === "x")).toHaveLength(BURST)
    expect(bruno.closed).toBeNull()
  })

  test("two tabs of the same person spend from the same bucket", async () => {
    const name = room()
    const [one, two] = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:ana", { sid: "s2" }),
    ]
    const bruno = await Peer.open(name, "user:bruno")
    const { arrived } = await stopClock(name, { messages: 2 })
    spam(one, 10)
    await arrived(10)
    for (const p of [two, bruno]) p.say("hi")
    expect(await two.out()).toEqual(TOO_MANY)
    await bruno.heard("hi")
    expect([one.closed, bruno.closed]).toEqual([null, null])
  })

  test("an agent spends from the bucket of whoever answers for it, and not from that of another equal agent", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const agent = await Peer.open(name, "agent:writer")
    const other = await Peer.open(name, "agent:writer", { by: "user:bruno" })
    const { arrived } = await stopClock(name, { messages: 2 })
    spam(agent, 10)
    await arrived(10)
    for (const p of [ana, other]) p.say("hi")
    expect(await ana.out()).toEqual(TOO_MANY)
    await other.heard("hi")
    expect([agent.closed, other.closed]).toEqual([null, null])
  })

  test("the mark that the room asks for does not close someone who only went over the pace", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const { arrived } = await stopClock(name, { messages: 2 })
    spam(ana, 10)
    await arrived(10)
    await reach(name, (o: { broadcast(frame: string): void }) =>
      o.broadcast(JSON.stringify({ t: "pad", pad: "x".repeat(300_000) })),
    )
    await arrived(11)
    expect([ana.marks, ana.closed]).toEqual([1, null])
  })
})

describe("bytes per second", () => {
  const TOO_MANY = { code: Close.limited, reason: "too many bytes" }

  test("past the burst of 8 MB, closes with 4429", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const bruno = await Peer.open(name, "user:bruno")
    const { arrived } = await stopClock(name)
    for (let i = 0; i < 5; i++) ana.ws.send(new Uint8Array(1_400_000))
    await arrived(5)
    bruno.say("hi")
    await ana.heard("hi")
    expect(ana.closed).toBeNull()
    ana.ws.send(new Uint8Array(1_400_000))
    expect(await ana.out()).toEqual(TOO_MANY)
    expect(bruno.closed).toBeNull()
  })

  test("presence ignored because of the pace also counts in the volume, and ends up closing", async () => {
    const name = room()
    const ana = await Peer.open(name, "user:ana")
    const { arrived } = await stopClock(name, { messages: 2, bytes: 1_000 })
    const state = (i: number) => String(i).padEnd(3_900, "x")
    for (let i = 1; i <= 20; i++) ana.here(state(i))
    await arrived(20)
    expect(await stateOf(name, "user:ana")).toBe(state(10))
    expect(ana.closed).toBeNull()
    ana.here(state(21))
    expect(await ana.out()).toEqual(TOO_MANY)
  })
})

describe("a message out of format", () => {
  test("a text frame fits up to 64 thousand characters, and what goes over is not even read", async () => {
    const name = room()
    const [ana, bruno] = [
      await Peer.open(name, "user:ana"),
      await Peer.open(name, "user:bruno"),
    ]
    const { length } = JSON.stringify({ t: "x", pad: "" })
    ana.send({ t: "x", pad: "x".repeat(64_000 - length) })
    ana.say("fitted")
    await bruno.heard("fitted")
    ana.ws.send("[".repeat(64_001))
    expect(await ana.out()).toEqual({
      code: Close.too_big,
      reason: "frame too big",
    })
    expect(bruno.closed).toBeNull()
  })

  test.each(["", "x", "{", "[]", "null", "7", '"x"'])(
    "%j closes with 4400, and only for the sender",
    async (raw) => {
      const name = room()
      const ana = await Peer.open(name, "user:ana")
      const bruno = await Peer.open(name, "user:bruno")
      ana.ws.send(raw)
      expect(await ana.out()).toEqual({
        code: Close.bad_message,
        reason: "bad message",
      })
      expect(bruno.closed).toBeNull()
    },
  )
})
