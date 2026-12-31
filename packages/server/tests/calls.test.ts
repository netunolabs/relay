import { conversationBlock } from "@netunolabs/relay-contract"
import { decodeJwt } from "jose"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  DOC,
  type Message,
  type NewMessage,
  Relay,
  RelayError,
} from "../src/index.ts"
import {
  CALLBACK_SECRET,
  errorOf,
  FakeRelay,
  hurried,
  KEY,
  ROOM,
  refusal,
  SECRET,
  tick,
} from "./fake-relay.ts"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const OPTIONS = {
  ...{ url: "https://relay.test", key: KEY.privateJwk },
  ...{ secret: SECRET, callbackSecret: CALLBACK_SECRET },
}
const PATH = `rooms/${encodeURIComponent(ROOM)}`
const drop = () => undefined
const page = (status: number) => () => ({ status, body: "<html>error</html>" })
const writer = () => ({
  ...{ actor: "agent:writer", by: "user:ana", iat: Date.now() },
})

describe("each call", () => {
  test("an event reaches the room, for everyone or only for some", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    const event = { type: "tree-changed", depth: [1, null] }
    await room.broadcast(event)
    await room.broadcast("only you", { to: ["user:ana"] })
    expect(fake.room().events).toEqual([
      { event },
      { event: "only you", to: ["user:ana"] },
    ])
    expect(fake.paths).toEqual([`${PATH}/event`, `${PATH}/event`])
  })

  test("a message goes with its text or with its parts", async () => {
    const fake = await FakeRelay.open()
    const chat = fake.client().room(ROOM).conversation("chat")
    const who = writer()
    const first = await chat.post({
      ...{ ...who, text: "report ready", to: ["agent:reviewer"] },
    })
    const part = { type: "data", id: "f1", name: "file", data: 7 } as const
    const second = await chat.post({
      ...{ actor: "user:ana", iat: who.iat, id: "m2", parts: [part] },
    })
    expect(first).toEqual({ id: expect.any(String), seq: 1 })
    expect(second).toEqual({ id: "m2", seq: 2 })
    expect(fake.room().messages).toEqual([
      {
        ...{
          conversation: "chat",
          id: first.id,
          ...who,
          to: ["agent:reviewer"],
        },
        parts: [{ type: "text", text: "report ready" }],
      },
      {
        ...{ conversation: "chat", id: "m2", actor: "user:ana", iat: who.iat },
        ...{ parts: [part], to: [] },
      },
    ])
  })

  test("the app speaks for itself, and calls an agent on behalf of someone", async () => {
    const fake = await FakeRelay.open()
    const chat = fake.client().room(ROOM).conversation("chat")
    const [app, to] = [
      { actor: "system:routine", iat: Date.now() },
      ["agent:a"],
    ]
    const say = (message: NewMessage) => chat.post(message)
    await say({ ...app, id: "m1", text: "it is 9 o'clock" })
    await say({ ...app, id: "m2", by: "user:ana", text: "sum it up", to })
    const heard = fake.room().messages.map(({ id, by, to }) => [id, by, to])
    expect(heard).toEqual([
      ["m1", undefined, []],
      ["m2", "user:ana", to],
    ])
    for (const change of [{ to }, { actor: "system:realtime" }])
      expect(await errorOf(say({ ...app, text: "hi", ...change }))).toEqual({
        ...{ code: "bad_request", status: 400, failed: [] },
      })
  })

  test("the agents that a conversation always calls are changed and removed", async () => {
    const fake = await FakeRelay.open()
    const chat = fake.client().room(ROOM).conversation("chat")
    const { agents } = fake.room()
    await chat.setAgents(["agent:a", "agent:b"])
    expect(agents.get("chat")).toEqual(["agent:a", "agent:b"])
    await chat.setAgents([])
    expect(agents.get("chat")).toEqual([])
    expect(fake.paths).toEqual([`${PATH}/agents`, `${PATH}/agents`])
    expect(await errorOf(chat.setAgents(["user:ana"]))).toMatchObject({
      code: "bad_request",
    })
  })

  test("the same id says that the message was already there", async () => {
    const fake = await FakeRelay.open()
    const chat = fake.client().room(ROOM).conversation("chat")
    const message = { ...writer(), id: "m1", text: "hi" }
    await chat.post(message)
    const again = await chat.post(message)
    expect(again).toEqual({ id: "m1", seq: 1, repeated: true })
  })

  test("the current state is that of the block asked for", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    fake.room().editor = 3
    const doc = await room.getDoc()
    expect(doc).toEqual({ seq: 0, editor: 3, data: "AAA=", text: {} })
    const chat = await room.conversation("chat").getState()
    expect(chat).toEqual({ seq: 0, messages: [], answering: [] })
    const asked = fake.calls.map((c) => c.body)
    expect(asked).toEqual([{ block: DOC }, { block: "conversation:chat" }])
  })

  test("old messages come by page, up to one of them", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    const chat = room.conversation("chat")
    const log = Array.from(
      { length: 60 },
      (_, i): Message => ({
        ...{ id: `m${i + 1}`, seq: i + 1, actor: "user:ana", by: null },
        ...{ at: 1, parts: [], status: "done" },
      }),
    )
    fake.room().logs.set("chat", log)
    const read = async (page?: { before?: number; max?: number }) =>
      (await chat.getMessages(page)).map(({ seq }) => seq)
    expect(await read()).toEqual(log.slice(10).map(({ seq }) => seq))
    expect(await read({ max: 2 })).toEqual([59, 60])
    expect(await read({ before: 11, max: 3 })).toEqual([8, 9, 10])
    expect(await read({ before: 1 })).toEqual([])
    expect(await room.conversation("other").getMessages()).toEqual([])
    expect(fake.paths[0]).toBe(`${PATH}/history`)
    const wrong = errorOf(read({ max: 201 }))
    expect(await wrong).toMatchObject({ code: "bad_request" })
  })

  test("an agent shows itself, changes what it shows and leaves", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    const permit = writer()
    const agent = { ...permit, name: "Writer" }
    await room.showAgent({ ...agent, presence: { status: "reading" } })
    const last = { ttlMs: 600_000, level: "read", typing: "chat" } as const
    await room.showAgent({ ...agent, ...last })
    const old = permit.iat - 3_600_000
    await room.hideAgent({ ...permit, iat: old })
    expect(fake.room().shown).toEqual([
      { ...agent, ttlMs: 30_000, presence: { status: "reading" } },
      { ...agent, ...last },
      { ...permit, name: "", iat: old, ttlMs: 0 },
    ])
    const late = room.showAgent({ ...agent, iat: old })
    expect(await errorOf(late)).toMatchObject({ code: "expired" })
  })

  test("an agent shows itself for 1 s to 1 h, and any other time never leaves here", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    const agent = { ...writer(), name: "Writer" }
    for (const ttlMs of [0, -1, 999, 1_500.5, 3_600_001, Number.NaN]) {
      const shown = room.showAgent({ ...agent, ttlMs })
      await expect(shown, `${ttlMs}`).rejects.toThrow("`hideAgent`")
    }
    expect(fake.calls).toEqual([])
    for (const ttlMs of [1_000, 3_600_000])
      await room.showAgent({ ...agent, ttlMs })
    expect(fake.room().shown.map(({ ttlMs }) => ttlMs)).toEqual([
      ...[1_000, 3_600_000],
    ])
  })

  test("the exit of an agent carries only who it is", async () => {
    const fake = await FakeRelay.open()
    const agent = { ...writer(), name: "Writer", presence: { at: "x" } }
    await fake.client().room(ROOM).hideAgent(agent)
    const { actor, by, iat } = agent
    const body = { actor, by, iat, name: "", ttlMs: 0 }
    expect(fake.calls).toEqual([{ path: `${PATH}/presence`, body }])
  })

  test("who is in the room comes by person, with the connections of each one", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    expect(await room.getPeople()).toEqual([])
    const kit = { cursor: { anchor: 1 }, typing: "chat" }
    const ana = { actor: "user:ana", name: "Ana" }
    const agent = { actor: "agent:writer", name: "Writer" }
    fake.room().people.push(
      { ...ana, id: "c1", level: "write", state: { page: 3 }, kit },
      {
        ...{ ...agent, id: "c2", by: "user:ana", level: "read" },
        ...{ state: null, kit: null },
      },
      // A tab can publish any JSON.
      {
        ...{ id: "c3", actor: "user:bia", name: "Bia", level: "read" },
        ...{ state: ["x"], kit: { typing: "a b" } },
      },
      { ...ana, id: "c4", level: "read", state: null, kit: null },
      {
        ...{ ...agent, id: "c5", by: "user:bia", level: "write" },
        ...{ state: { page: 1 }, kit: null },
      },
    )
    const quiet = { presence: {}, typing: null }
    expect(await room.getPeople()).toEqual([
      {
        ...{ id: "user:ana", name: "Ana" },
        connections: [
          { id: "c1", level: "write", presence: { page: 3 }, typing: "chat" },
          { id: "c4", level: "read", ...quiet },
        ],
      },
      {
        ...{ id: "agent:writer", name: "Writer", by: "user:bia" },
        connections: [
          { id: "c2", by: "user:ana", level: "read", ...quiet },
          {
            ...{ id: "c5", by: "user:bia", level: "write" },
            ...{ presence: { page: 1 }, typing: null },
          },
        ],
      },
      {
        ...{ id: "user:bia", name: "Bia" },
        connections: [{ id: "c3", level: "read", ...quiet }],
      },
    ])
  })

  test("the editor version, a resume and what is deleted", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    const at = Date.now()
    await room.setEditorVersion(4)
    await room.resume()
    await room.resume(conversationBlock("chat"))
    await room.deleteDoc()
    await room.conversation("chat").delete()
    await room.delete({ at })
    const { editor, resumed, erased } = fake.room()
    expect(editor).toBe(4)
    expect(resumed).toEqual(["everything", "conversation:chat"])
    expect(erased).toEqual([DOC, "conversation:chat", at])
  })

  test("what JSON cannot write never leaves here", async () => {
    const fake = await FakeRelay.open()
    const loop: Record<string, unknown> = {}
    loop.self = loop
    const sent = fake.client().room(ROOM).broadcast(loop)
    const bad = { code: "bad_request", status: 400, failed: [] }
    expect(await errorOf(sent)).toEqual(bad)
    expect(fake.calls).toEqual([])
  })
})

describe("getting a room, or a conversation in it", () => {
  test("makes no request", async () => {
    const fetched = vi.spyOn(globalThis, "fetch")
    const room = new Relay(OPTIONS).room(ROOM)
    const chat = room.conversation("chat")
    await tick()
    expect([room.id, chat.name]).toEqual([ROOM, "chat"])
    expect(fetched).not.toHaveBeenCalled()
  })

  test("throws at once if the name is invalid", () => {
    const relay = new Relay(OPTIONS)
    const bad = expect.objectContaining({ code: "bad_request", status: 400 })
    for (const id of ["", "..", "a/b", "room with spaces", "a".repeat(129)])
      expect(() => relay.room(id), id).toThrow(bad)
    const room = relay.room(ROOM)
    for (const name of ["", "a/b", "a b", "a".repeat(65)])
      expect(() => room.conversation(name), name).toThrow(bad)
  })
})

describe("a refusal", () => {
  test("brings the code and the status of the contract, and is not repeated", async () => {
    const fake = await FakeRelay.open()
    const chat = fake.client().room(ROOM).conversation("chat")
    const codes = [
      ...(["busy", "conflict", "day", "revoked"] as const),
      ...(["disabled", "unsupported", "misconfigured"] as const),
    ]
    for (const code of codes) {
      fake.next.push(() => refusal(code))
      const sent = chat.post({ ...writer(), text: "hi" })
      const { status } = refusal(code)
      expect(await errorOf(sent)).toEqual({ code, status, failed: [] })
    }
    expect(fake.calls.length).toBe(codes.length)
  })

  test("from a misconfigured relay says which variable is missing", async () => {
    const fake = await FakeRelay.open()
    const lacking = () => refusal("misconfigured", { name: "CALLBACK_URL" })
    fake.next.push(lacking, lacking)
    const relay = fake.client()
    const kick = relay.kick({ who: ["user:ana"], at: 1 })
    await expect(kick).rejects.toThrow("misconfigured: CALLBACK_URL")
    const read = relay.room(ROOM).getDoc()
    await expect(read).rejects.toThrow("CALLBACK_URL")
  })

  test("for a wrong secret is `unauthenticated`", async () => {
    const fake = await FakeRelay.open()
    const wrong = fake.client({ secret: "other" }).room(ROOM)
    const error = await wrong.getDoc().catch((e) => e)
    expect(error).toBeInstanceOf(RelayError)
    expect(error).toMatchObject({ code: "unauthenticated", status: 401 })
  })

  test("during a swap, the new secret is the one that signs", async () => {
    const fake = await FakeRelay.open()
    const roomWith = (secret: string) => fake.client({ secret }).room(ROOM)
    await roomWith(`${SECRET},old`).getDoc()
    const old = roomWith(`old,${SECRET}`).getDoc()
    expect(await errorOf(old)).toMatchObject({ code: "unauthenticated" })
  })

  test("from something that is not the relay is `unreachable`, with the status it had", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    for (const status of [200, 301, 403, 404]) {
      fake.next.push(page(status))
      const error = await errorOf(room.getDoc())
      expect(error).toMatchObject({ code: "unreachable", status })
    }
  })

  test("a redirect does not take the request to another URL", async () => {
    const [fake, other] = [await FakeRelay.open(), await FakeRelay.open()]
    fake.next.push((_, res) => {
      res.setHeader("location", `${other.url}/internal/${PATH}/state`)
      return { status: 307, body: {} }
    })
    const error = await errorOf(fake.client().room(ROOM).getDoc())
    expect(error).toMatchObject({ code: "unreachable", status: 307 })
    expect(other.calls).toEqual([])
  })
})

describe("a failure that passes on its own", () => {
  test("is repeated, with the same message", async () => {
    const fake = await FakeRelay.open()
    fake.next.push(drop, () => refusal("unavailable"), page(502))
    const chat = fake.client().room(ROOM).conversation("chat")
    const hi = { ...writer(), text: "hi" }
    const sent = await hurried(() => chat.post(hi))
    expect(sent.seq).toBe(1)
    const bodies = fake.calls.map((c) => c.body)
    expect(bodies).toEqual(Array(4).fill(bodies[0]))
  })

  test("is also repeated when asking who is in the room", async () => {
    const fake = await FakeRelay.open()
    fake.next.push(drop, page(502))
    expect(await fake.client().room(ROOM).getPeople()).toEqual([])
    expect(fake.calls.length).toBe(3)
  })

  test("and when reading old messages", async () => {
    const fake = await FakeRelay.open()
    fake.next.push(drop, page(502))
    const chat = fake.client().room(ROOM).conversation("chat")
    expect(await chat.getMessages()).toEqual([])
    expect(fake.calls.length).toBe(3)
  })

  test("and when saying who a conversation always calls", async () => {
    const fake = await FakeRelay.open()
    fake.next.push(drop, page(502))
    const chat = fake.client().room(ROOM).conversation("chat")
    await chat.setAgents(["agent:a"])
    expect(fake.room().agents.get("chat")).toEqual(["agent:a"])
    expect(fake.calls.length).toBe(3)
  })

  test("becomes the error after the fourth time", async () => {
    const fake = await FakeRelay.open()
    fake.next.push(drop, drop, drop, page(500))
    const room = fake.client().room(ROOM)
    const error = await hurried(() => errorOf(room.getDoc()))
    expect(error).toMatchObject({ code: "unavailable", status: 500 })
    expect(fake.calls.length).toBe(4)
  })

  test("on an event is an error at once: repeated, it would arrive twice", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    fake.next.push(drop)
    const error = await errorOf(room.broadcast("hi"))
    expect(error).toMatchObject({ code: "unreachable", status: 0 })
    fake.next.push(() => refusal("unavailable"))
    const other = await errorOf(room.broadcast("hi"))
    expect(other).toMatchObject({ code: "unavailable", status: 503 })
    expect(fake.calls.length).toBe(2)
  })

  test("when showing an agent too: repeated, it would undo the next one", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    const permit = writer()
    fake.next.push(() => refusal("unavailable"))
    const shown = room.showAgent({ ...permit, name: "Writer" })
    const lost = await errorOf(shown)
    expect(lost).toMatchObject({ code: "unavailable", status: 503 })
    expect(fake.room().shown).toEqual([])
    fake.next.push(drop)
    await room.hideAgent(permit)
    expect(fake.room().shown).toEqual([{ ...permit, name: "", ttlMs: 0 }])
    expect(fake.calls.length).toBe(3)
  })

  test("with a silent relay, the call ends in 20 s, repeats included", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const cut = new AbortController()
      setTimeout(() => cut.abort(), ms)
      return cut.signal
    })
    const fetched = vi.spyOn(globalThis, "fetch")
    fetched.mockRejectedValueOnce(new TypeError("the network went down"))
    fetched.mockImplementation(
      (_, init) =>
        new Promise((_, fail) => {
          init?.signal?.addEventListener("abort", fail)
        }),
    )
    const began = Date.now()
    let isDone = false
    const failure = errorOf(new Relay(OPTIONS).room(ROOM).getDoc())
    void failure.finally(() => {
      isDone = true
    })
    // To sign takes real time, which the fake clock must not count.
    const tried = async (times: number) => {
      while (fetched.mock.calls.length < times) await tick()
    }
    await tried(1)
    await vi.advanceTimersByTimeAsync(250)
    await tried(2)
    await vi.advanceTimersByTimeAsync(began + 19_999 - Date.now())
    expect(isDone).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const want = { code: "timeout", status: 0, failed: [] }
    expect(await failure).toEqual(want)
    expect(fetched).toHaveBeenCalledTimes(2)
    expect(Date.now() - began).toBe(20_000)
  })
})

describe("an app that builds the client", () => {
  test("learns at once when something that every call needs is missing", () => {
    const { d: _, ...open } = KEY.privateJwk
    const { kid: __, ...unnamed } = KEY.privateJwk
    for (const change of [
      ...[{ url: "relay.acme.com" }, { url: "localhost:8787" }],
      ...[{ url: "wss://relay.acme.com" }, { callUrl: "relay:8787" }],
      ...[{ key: open }, { key: unnamed }],
    ])
      expect(() => new Relay({ ...OPTIONS, ...change })).toThrow(RelayError)
  })

  test("and reads which option is wrong", () => {
    const made = (change: object) => () => new Relay({ ...OPTIONS, ...change })
    for (const name of ["url", "callUrl", "secret", "callbackSecret"])
      expect(made({ [name]: "" })).toThrow(`\`${name}\` is empty`)
    for (const name of ["url", "callUrl"])
      expect(made({ [name]: "relay:8790" })).toThrow(
        `\`${name}\` is not the URL of the relay: relay:8790`,
      )
  })

  test("may call the relay at an address that its tickets do not name", async () => {
    const fake = await FakeRelay.open()
    const [url, callUrl] = ["https://relay.acme.com", `${fake.url}/ignored`]
    const relay = fake.client({ url, callUrl })
    const { ticket } = await relay.createTicket({
      ...{ room: ROOM, level: "read", iat: Date.now() },
      ...{ person: "user:ana", name: "Ana" },
    })
    expect(decodeJwt(ticket).aud).toBe(url)
    await relay.room(ROOM).broadcast("hi")
    await relay.kick({ who: ["user:ana"], at: Date.now() })
    expect(fake.paths).toEqual([`${PATH}/event`, "kick"])
  })

  test("gives only the secret it will need", async () => {
    const { url, key } = OPTIONS
    const relay = new Relay({ url, key })
    const { ticket } = await relay.createTicket({
      ...{ room: ROOM, level: "read", iat: Date.now() },
      ...{ person: "user:ana", name: "Ana" },
    })
    expect(ticket).toMatch(/^ey/)
    expect(() => relay.room(ROOM)).toThrow("`secret`")
    await expect(relay.kick({ who: ["user:ana"], at: 1 })).rejects.toThrow(
      "`secret`",
    )
    expect(() => relay.handler({})).toThrow("`callbackSecret`")
  })

  test("and an environment variable that does not exist is the same as giving none", async () => {
    const { url, key } = OPTIONS
    const unset = { secret: undefined, callbackSecret: undefined }
    const relay = new Relay({ url, key, ...unset, callUrl: undefined })
    expect(() => relay.room(ROOM)).toThrow("`secret`")
    expect(() => relay.handler({})).toThrow("`callbackSecret`")
  })
})
