import { Close, SUBPROTOCOL } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  RelaySocket,
  type SocketOptions,
  type Ticket,
  TicketError,
} from "../src/socket.ts"
import { FakeSocket, INIT } from "./fake-socket.ts"

const sockets: RelaySocket[] = []
const listeners = new Map<string, Set<() => void>>()
const tell = (event: "online" | "offline" | "pageshow") => {
  for (const listener of listeners.get(event) ?? []) listener()
}

beforeEach(() => {
  FakeSocket.install()
  listeners.clear()
  vi.useFakeTimers()
  // The middle of the random pick: the wait of each try is exact.
  vi.spyOn(Math, "random").mockReturnValue(0.5)
  vi.stubGlobal("addEventListener", (event: string, f: () => void) =>
    listeners.set(event, (listeners.get(event) ?? new Set()).add(f)),
  )
  vi.stubGlobal("removeEventListener", (event: string, f: () => void) =>
    listeners.get(event)?.delete(f),
  )
})

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const grant = (ticket: string): Ticket => ({
  ticket,
  url: "wss://relay.test",
  room: "test:1",
  level: "write",
})

function start(options: Partial<SocketOptions> = {}) {
  const got: unknown[] = []
  const status: string[] = []
  let asked = 0
  const ticket = vi.fn(options.ticket ?? (async () => grant(`t${++asked}`)))
  const socket = new RelaySocket({
    onMessage: (data) => got.push(data),
    onStatus: (s, reason) => status.push(reason ? `${s}: ${reason}` : s),
    ...options,
    ticket,
  })
  sockets.push(socket)
  socket.connect()
  return { socket, ticket, got, status }
}

const current = () => FakeSocket.current

async function opened(options: Partial<SocketOptions> = {}) {
  const started = start(options)
  await pass(0)
  current().accept()
  return { ...started, ws: current() }
}

const failing = (e: Error) => ({ ticket: () => Promise.reject(e) })

describe("the ticket request", () => {
  test("an older request failing does not drop the current connection", async () => {
    const first = Promise.withResolvers<Ticket>()
    const answers = [first.promise, Promise.resolve(grant("t2"))]
    const { socket, ticket } = start({
      ticket: () => answers.shift() ?? Promise.reject(new Error("asked again")),
    })
    tell("online")
    await pass(0)
    current().accept()
    first.reject(new Error("timeout"))
    await pass(5_000)
    expect([socket.status, socket.send("x")]).toEqual(["connected", true])
    expect([ticket.mock.calls.length, FakeSocket.all.length]).toEqual([2, 1])
  })

  test("a good answer to an older request opens nothing", async () => {
    const [first, second] = [
      Promise.withResolvers<Ticket>(),
      Promise.withResolvers<Ticket>(),
    ]
    const answers = [first.promise, second.promise]
    const { socket } = start({
      ticket: () => answers.shift() ?? Promise.reject(new Error("asked again")),
    })
    socket.disconnect()
    socket.connect()
    first.resolve(grant("old"))
    await pass(0)
    expect(FakeSocket.all).toHaveLength(0)
    second.resolve(grant("new"))
    await pass(0)
    expect(FakeSocket.all.map((ws) => ws.protocols)).toEqual([
      [SUBPROTOCOL, "new"],
    ])
  })

  test.each([
    ["fails", () => Promise.reject(new Error("503"))],
    ["arrives", () => Promise.resolve(grant("late"))],
  ])(
    "once destroyed, it does not ask for another when the answer %s",
    async (_, answer) => {
      const held = Promise.withResolvers<void>()
      const { socket, ticket } = start({
        ticket: () => held.promise.then(answer),
      })
      socket.destroy()
      held.resolve()
      await pass(600_000)
      expect([ticket.mock.calls.length, FakeSocket.all.length]).toEqual([1, 0])
      expect(socket.status).toBe("disconnected")
    },
  )

  test.each(["not_found", "unauthenticated", "conflict"])(
    "%s stops for good, until someone calls connect",
    async (code) => {
      const { socket, ticket, status } = start(failing(new TicketError(code)))
      await pass(600_000)
      tell("online")
      await pass(600_000)
      expect(ticket).toHaveBeenCalledTimes(1)
      expect(status).toEqual(["connecting", `denied: ${code}`])
      socket.connect()
      await pass(0)
      expect(ticket).toHaveBeenCalledTimes(2)
    },
  )

  test.each([
    new TicketError("rate_limited"),
    new TicketError("http_500"),
    new TypeError("not_found"),
  ])("%s passes by itself, and the wait grows up to 10 s", async (error) => {
    const at: number[] = []
    const { status } = start({
      ticket: () => {
        at.push(Date.now())
        return Promise.reject(error)
      },
    })
    await pass(17_000)
    const waits = at.slice(1).map((t, i) => t - (at[i] ?? 0))
    expect(waits).toEqual([200, 400, 800, 1_600, 3_200, 5_000, 5_000])
    expect(new Set(status)).toEqual(new Set(["connecting", "disconnected"]))
  })

  test("with a time from the API, the wait is that time plus the random pick", async () => {
    const { ticket } = start(failing(new TicketError("rate_limited", 3_000)))
    await pass(3_199)
    expect(ticket).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(ticket).toHaveBeenCalledTimes(2)
  })
})

describe("the connection", () => {
  test("brings the ticket in the subprotocol, and never in the URL", async () => {
    const query = () =>
      [
        ["doc", "a+b"],
        ["conversation", "one"],
        ["conversation", "two"],
      ] as [string, string][]
    await opened({ query })
    const { url, protocols, binaryType } = current()
    expect(url).toBe(
      "wss://relay.test/rooms/test%3A1?doc=a%2Bb&conversation=one&conversation=two",
    )
    expect(protocols).toEqual([SUBPROTOCOL, "t1"])
    expect(binaryType).toBe("arraybuffer")
  })

  test("outside the browser, it brings the caller's headers", async () => {
    const headers = { origin: "https://app.test" }
    await opened({ headers })
    expect(current().protocols).toEqual({
      protocols: [SUBPROTOCOL, "t1"],
      headers,
    })
  })

  test("each comeback asks for a new ticket, tells the level first and builds the query again", async () => {
    const order: string[] = []
    let turn = 0
    await opened({
      query: () => [["turn", String(++turn)]],
      onLevel: (level) => order.push(`${level} ${FakeSocket.all.length}`),
      onStatus: (status) => {
        if (status === "connected") order.push(status)
      },
    })
    current().hangUp(1006)
    await pass(200)
    current().accept()
    expect(FakeSocket.all.map((ws) => ws.protocols)).toEqual([
      [SUBPROTOCOL, "t1"],
      [SUBPROTOCOL, "t2"],
    ])
    expect(current().url).toMatch(/turn=2$/)
    expect(order).toEqual(["write 0", "connected", "write 1", "connected"])
  })

  test("a ticket for another room opens nothing, and the request repeats", async () => {
    const { ticket, socket } = start({ room: "test:2" })
    await pass(200 + 400)
    expect([ticket.mock.calls.length, FakeSocket.all.length]).toEqual([3, 0])
    ticket.mockResolvedValue({ ...grant("t"), room: "test:2" })
    await pass(800)
    current().accept()
    expect(socket.status).toBe("connected")
  })

  test("lets go of the current connection and comes back through another, with the wait of a drop", async () => {
    const { ws, socket, ticket, got } = await opened()
    tell("offline")
    expect(ws.closedWith).toBe(4000)
    ws.say("late")
    await pass(199)
    expect(ticket).toHaveBeenCalledTimes(1)
    await pass(1)
    current().accept()
    expect([socket.status, got]).toEqual(["connected", [INIT, INIT]])
    tell("offline")
    await pass(399)
    expect(ticket).toHaveBeenCalledTimes(2)
  })

  test("send says whether it was sent", async () => {
    const { socket } = start()
    expect(socket.send("early")).toBe(false)
    await pass(0)
    expect(socket.send("opening")).toBe(false)
    current().open()
    expect(socket.send("still at the door")).toBe(false)
    current().accept()
    expect(socket.send("now")).toBe(true)
    current().hangUp(1006)
    expect(socket.send("late")).toBe(false)
    expect(current().sent).toEqual(["ping", "ping", "now"])
  })

  test("gives the mark back as it came, and delivers the rest, except the pong", async () => {
    const { ws, got } = await opened()
    const bytes = new ArrayBuffer(2)
    for (const data of ["mark:a1b2", "pong", '{"t":"people"}', bytes])
      ws.onmessage?.({ data })
    expect(ws.sent).toEqual(["ping", "mark:a1b2"])
    expect(got).toEqual([INIT, '{"t":"people"}', bytes])
  })

  test("refused at the door, it never says it entered", async () => {
    const { status, socket } = start()
    await pass(0)
    current().open()
    current().onmessage?.({ data: "pong" })
    current().hangUp(Close.unavailable, "state unavailable")
    expect(status).toEqual(["connecting", "disconnected: state unavailable"])
    expect(socket.send("x")).toBe(false)
  })

  test.each([
    ["the ticket request", () => new Promise<Ticket>(() => {}), 0],
    ["the opening", async () => grant("t"), 1],
  ])(
    "with %s unanswered, it gives up in 30 s and tries again",
    async (_, answer, sockets) => {
      const { ticket, status } = start({ ticket: answer })
      await pass(29_999)
      expect([ticket.mock.calls.length, FakeSocket.all.length]).toEqual([
        1,
        sockets,
      ])
      await pass(1 + 200)
      expect(ticket).toHaveBeenCalledTimes(2)
      expect(status.at(-1)).toBe("connecting")
      await pass(60_000)
      expect(ticket.mock.calls.length).toBeGreaterThan(2)
    },
  )

  test.each([
    ["the browser, which fires error and close", true],
    ["Node 22, which only fires error", false],
  ])("when it cannot connect, it tries again soon: %s", async (_, closes) => {
    const { ticket, status } = start()
    for (const wait of [200, 400, 800]) {
      await pass(0)
      const { length } = ticket.mock.calls
      current().refuse({ closes })
      expect(status.at(-1)).toBe("disconnected")
      await pass(wait - 1)
      expect(ticket).toHaveBeenCalledTimes(length)
      await pass(1)
      expect(ticket).toHaveBeenCalledTimes(length + 1)
    }
  })

  test("the error of an open connection waits for the close, which brings the code", async () => {
    const { ws, status } = await opened()
    ws.onerror?.()
    expect(status.at(-1)).toBe("connected")
    ws.hangUp(Close.limited, "size")
    expect(status.at(-1)).toBe("disconnected: size")
  })

  test("turned away after having worked, it waits longer each time", async () => {
    const at: number[] = []
    const ticket = async () => {
      at.push(Date.now())
      return grant("t")
    }
    await opened({ ticket })
    await pass(20_000)
    for (let i = 0; i < 5; i++) {
      current().hangUp(1006)
      await pass(10_000)
    }
    const [, ...tries] = at
    expect(tries.map((t, i) => t - (at[0] ?? 0) - 20_000 - i * 10_000)).toEqual(
      [200, 400, 800, 1_600, 3_200],
    )
  })

  test("an answer that arrives after giving up opens nothing", async () => {
    const slow = Promise.withResolvers<Ticket>()
    const answers = [slow.promise]
    start({ ticket: () => answers.shift() ?? new Promise<Ticket>(() => {}) })
    await pass(30_200)
    slow.resolve(grant("old"))
    await pass(0)
    expect(FakeSocket.all).toHaveLength(0)
  })
})

describe("the ping", () => {
  test("with an answer, the connection stays", async () => {
    const { ws, status } = await opened()
    for (let i = 0; i < 5; i++) {
      await pass(25_000)
      ws.onmessage?.({ data: "pong" })
    }
    await pass(24_999)
    expect(ws.sent).toEqual(Array(6).fill("ping"))
    expect([ws.closedWith, status]).toEqual([null, ["connecting", "connected"]])
  })

  test("the room's frames also count as an answer", async () => {
    const { ws } = await opened()
    for (let i = 0; i < 12; i++) {
      await pass(5_000)
      ws.onmessage?.({ data: '{"t":"people"}' })
    }
    expect(ws.closedWith).toBeNull()
  })

  test.each([25_000, 5_000])(
    "every %d ms, 10 s without an answer and it comes back through another, without waiting for the close",
    async (pingMs) => {
      const { ws, socket } = await opened({ pingMs })
      await pass(pingMs + 9_999)
      expect(ws.closedWith).toBeNull()
      await pass(1)
      expect(ws.closedWith).toBe(4000)
      await pass(200)
      current().accept()
      ws.hangUp(1006)
      expect([socket.status, FakeSocket.all.length]).toEqual(["connected", 2])
    },
  )
})

describe("the close by the room", () => {
  test.each([
    ["ticket", Close.bad_ticket, 200],
    ["kicked", Close.kicked, 1_200],
    ["silent", Close.stale, 200],
    ["limit", Close.limited, 5_200],
    ["room down", Close.unavailable, 200],
    ["misconfigured", Close.misconfigured, 200],
    ["a code from a future version", 4499, 200],
    ["a drop", 1006, 200],
  ])("%s (%d) waits %d ms and asks for another ticket", async (_, code, ms) => {
    const { ticket, status } = await opened()
    current().hangUp(code, "reason")
    expect(status.at(-1)).toBe("disconnected: reason")
    await pass(ms - 1)
    expect(ticket).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(ticket).toHaveBeenCalledTimes(2)
  })

  test("tells the listener the name of the code, and nothing when the network drops", async () => {
    const codes: unknown[] = []
    await opened({ onStatus: (status, _, code) => codes.push([status, code]) })
    current().hangUp(Close.limited)
    await pass(5_200)
    current().hangUp(1006)
    expect(codes).toEqual([
      ["connecting", null],
      ["connected", null],
      ["disconnected", "limited"],
      ["connecting", null],
      ["disconnected", null],
    ])
  })

  test("the wait only starts over after a connection of more than 10 s", async () => {
    const { ticket } = await opened()
    const lasting = async (ms: number, wait: number) => {
      await pass(ms)
      current().hangUp(1006)
      const { length } = ticket.mock.calls
      await pass(wait - 1)
      expect(ticket).toHaveBeenCalledTimes(length)
      await pass(1)
      expect(ticket).toHaveBeenCalledTimes(length + 1)
      current().accept()
    }
    await lasting(0, 200)
    await lasting(0, 400)
    await lasting(10_000, 800)
    await lasting(10_001, 200)
    await lasting(0, 400)
  })
})

describe("the browser's network", () => {
  test("without a network, it closes at once. Once it is back, it connects now and the wait starts over", async () => {
    const answers = [Promise.resolve(grant("t1"))]
    const { ws, ticket, status } = await opened({
      ticket: () => answers.shift() ?? Promise.reject(new Error("offline")),
    })
    tell("offline")
    expect([ws.closedWith, status.at(-1)]).toEqual([
      4000,
      "disconnected: local",
    ])
    await pass(200 + 400 + 800 + 1_600)
    expect(ticket).toHaveBeenCalledTimes(5)
    tell("online")
    expect(ticket).toHaveBeenCalledTimes(6)
    await pass(200)
    expect(ticket).toHaveBeenCalledTimes(7)
  })

  test("with the connection open, the network coming back does not open another", async () => {
    const { ticket } = await opened()
    tell("online")
    await pass(1_000)
    expect(ticket).toHaveBeenCalledTimes(1)
  })
})

describe("the tab that comes back to the screen", () => {
  const tab = new EventTarget() as EventTarget & { visibilityState: string }
  const turn = (state: "visible" | "hidden") => {
    tab.visibilityState = state
    tab.dispatchEvent(new Event("visibilitychange"))
  }

  beforeEach(() => {
    tab.visibilityState = "visible"
    vi.stubGlobal("document", tab)
  })

  test("asks at once whether the connection is still alive, and comes back through another", async () => {
    const { ws, socket } = await opened()
    turn("hidden")
    expect(ws.sent).toEqual(["ping"])
    turn("visible")
    expect(ws.sent).toEqual(["ping", "ping"])
    await pass(9_999)
    expect(ws.closedWith).toBeNull()
    await pass(1 + 200)
    current().accept()
    expect([socket.status, FakeSocket.all.length]).toEqual(["connected", 2])
  })

  const MINUTE = 60_000

  describe.each(["bad_message", "forbidden", "too_big", "outdated"] as const)(
    "the %s close is final",
    (code) => {
      test("in the next 10 minutes, no ticket is asked for", async () => {
        const { ticket, status, ws } = await opened()
        ticket.mockClear()
        ws.hangUp(Close[code], "reason")
        expect(status).toEqual(["connecting", "connected", "denied: reason"])
        for (let i = 0; i < 10; i++) {
          await pass(MINUTE)
          tell("offline")
          tell("online")
        }
        expect(ticket).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
      })

      test("also if the room closes before letting it in", async () => {
        const { ticket } = start()
        await pass(0)
        ticket.mockClear()
        current().open()
        current().hangUp(Close[code], "reason")
        await pass(10 * MINUTE)
        expect(ticket).not.toHaveBeenCalled()
      })

      test("and calling connect reopens it", async () => {
        const { socket, ticket, ws } = await opened()
        ws.hangUp(Close[code])
        ticket.mockClear()
        socket.connect()
        await pass(0)
        current().accept()
        expect([ticket.mock.calls.length, socket.status]).toEqual([
          1,
          "connected",
        ])
      })
    },
  )

  test.each(["bad_message", "forbidden", "too_big"] as const)(
    "coming back to the tab asks for nothing after %s",
    async (code) => {
      const { ticket, ws } = await opened()
      ws.hangUp(Close[code])
      ticket.mockClear()
      turn("hidden")
      turn("visible")
      tell("pageshow")
      await pass(10 * MINUTE)
      expect(ticket).not.toHaveBeenCalled()
    },
  )

  test("after outdated, each comeback to the tab tries only once", async () => {
    const { ticket, ws, status } = await opened()
    ws.hangUp(Close.outdated, "old")
    ticket.mockClear()
    for (let turns = 1; turns <= 3; turns++) {
      turn("hidden")
      await pass(MINUTE)
      expect(ticket).toHaveBeenCalledTimes(turns - 1)
      turn("visible")
      tell("pageshow")
      await pass(0)
      current().open()
      current().hangUp(Close.outdated, "old")
      expect(status.at(-1)).toBe("denied: old")
      await pass(10 * MINUTE)
      expect(ticket).toHaveBeenCalledTimes(turns)
    }
    turn("visible")
    await pass(0)
    current().accept()
    expect(status.at(-1)).toBe("connected")
  })

  describe("three tickets refused in a row", () => {
    /** Each connection is refused at the door. Says when each ticket was asked for. */
    function refused() {
      const at: number[] = []
      const begun = Date.now()
      const started = start({
        ticket: async () => {
          at.push(Date.now() - begun)
          queueMicrotask(() => queueMicrotask(turnAway))
          return grant("t")
        },
      })
      const turnAway = () => {
        const ws = FakeSocket.all.at(-1)
        if (ws?.readyState !== 0) return
        ws.open()
        ws.hangUp(Close.bad_ticket, "expired")
      }
      return { ...started, at }
    }

    test("after them, one every 5 minutes", async () => {
      const { at, status } = refused()
      await pass(MINUTE)
      expect(at).toEqual([0, 200, 600])
      expect(status.at(-1)).toBe("disconnected: expired")
      await pass(15 * MINUTE)
      expect(at).toHaveLength(6)
      const waits = at.slice(3).map((t, i) => t - (at[i + 2] ?? 0))
      for (const wait of waits) {
        expect(wait).toBeGreaterThanOrEqual(5 * MINUTE)
        expect(wait).toBeLessThanOrEqual(5 * MINUTE + 5_000)
      }
    })

    test("the network coming back does not ask for another, and coming back to the tab asks for one", async () => {
      const { at } = refused()
      await pass(MINUTE)
      tell("offline")
      tell("online")
      await pass(0)
      expect(at).toHaveLength(3)
      turn("hidden")
      turn("visible")
      tell("pageshow")
      await pass(4 * MINUTE)
      expect(at).toHaveLength(4)
      await pass(2 * MINUTE)
      expect(at).toHaveLength(5)
    })

    test("entering starts the count over", async () => {
      const { ticket } = await opened()
      for (let i = 0; i < 2; i++) {
        current().hangUp(Close.bad_ticket)
        await pass(1_000)
      }
      current().accept()
      ticket.mockClear()
      for (let i = 0; i < 2; i++) {
        current().hangUp(Close.bad_ticket)
        await pass(2_000)
      }
      expect(ticket).toHaveBeenCalledTimes(2)
    })
  })

  test("also when the page leaves the browser cache", async () => {
    const { ws } = await opened()
    tell("pageshow")
    expect(ws.sent).toEqual(["ping", "ping"])
  })

  test("without a connection it does nothing, and once destroyed it no longer listens", async () => {
    const [added, removed] = [
      vi.spyOn(tab, "addEventListener"),
      vi.spyOn(tab, "removeEventListener"),
    ]
    const { ws, socket, ticket } = await opened()
    ws.hangUp(1006)
    turn("visible")
    tell("pageshow")
    expect(ticket).toHaveBeenCalledTimes(1)
    await pass(200)
    current().accept()
    socket.destroy()
    turn("visible")
    tell("pageshow")
    expect(current().sent).toEqual(["ping"])
    expect([...listeners.values()].map((l) => l.size)).toEqual([0, 0, 0])
    expect(removed.mock.calls).toEqual(added.mock.calls)
    expect(added).toHaveBeenCalledTimes(1)
  })
})

describe("destroying", () => {
  test("closes with 1000 and leaves no timer or listener", async () => {
    const { ws, socket, status } = await opened()
    await pass(25_000)
    socket.destroy()
    expect([ws.closedWith, status.at(-1)]).toEqual([1000, "disconnected"])
    expect(vi.getTimerCount()).toBe(0)
    expect([...listeners.values()].map((l) => l.size)).toEqual([0, 0])
  })

  test("in the middle of the wait, nobody comes back", async () => {
    const { socket, ticket } = await opened()
    current().hangUp(Close.limited)
    socket.destroy()
    await pass(600_000)
    expect(ticket).toHaveBeenCalledTimes(1)
  })

  test("on hearing it dropped, nobody comes back", async () => {
    const { socket, ticket } = await opened({
      onStatus: (status) => {
        if (status === "disconnected") socket.destroy()
      },
    })
    current().hangUp(Close.kicked, "revoked")
    expect(vi.getTimerCount()).toBe(0)
    await pass(600_000)
    expect(ticket).toHaveBeenCalledTimes(1)
  })

  test("on hearing it entered, nothing else arrives", async () => {
    const { socket, got } = start({
      onStatus: (status) => {
        if (status === "connected") socket.destroy()
      },
    })
    await pass(0)
    current().accept()
    expect(got).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  test("on hearing the level, no connection opens and nothing is asked for", async () => {
    const query = vi.fn(() => [])
    const { socket } = start({ onLevel: () => socket.destroy(), query })
    await pass(0)
    expect(FakeSocket.all).toHaveLength(0)
    expect(query).not.toHaveBeenCalled()
  })
})
