import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { status as local, rooms } from "../../cli/src/inspect/examples.ts"
import { type Api, Refused } from "../src/api/client.ts"
import type { Status } from "../src/api/protocol.ts"
import { Session } from "../src/state/session.ts"
import { sockets } from "./fake-socket.ts"

const upTo = (last: number) =>
  Array.from({ length: last }, (_, i) => ({ n: i + 1 }))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const offline = () =>
  Promise.reject(new Refused({ code: "offline", message: "no answer" }))

function stage(status: Status = local) {
  const wires = sockets()
  const empty = async () => ({ rows: [], hasMore: false })
  const api = {
    status: vi.fn(async () => status),
    rooms: vi.fn(async () => ({ rooms, hasMore: false })),
    frames: vi.fn(async () => ({ rows: upTo(3), hasMore: false })),
    calls: vi.fn(empty),
    logs: vi.fn(empty),
  }
  const session = new Session({
    api: api as unknown as Api,
    open: wires.open,
  })
  const greet = (change: Partial<Status> = {}) =>
    wires.last().say({
      ...{ t: "hello", status: { ...status, ...change } },
      ...{ lines: [], faults: [] },
    })
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const start = async () => {
    await session.start()
    if (wires.all.length) greet()
    await settle()
  }
  return { api, session, wires, greet, settle, start }
}

const framesOf = ({ state }: Session) => state.frames.rows.map(({ n }) => n)

it("asks for the status, opens the channel and reads what was already there", async () => {
  const { session, start } = stage()
  expect(session.state.link).toBe("opening")
  await start()
  expect(session.state).toMatchObject({ link: "open", rooms })
  expect(framesOf(session)).toEqual([1, 2, 3])
})

it("keeps what it had when the connection is lost, and comes back on its own", async () => {
  const { api, session, wires, greet, settle, start } = stage()
  await start()
  wires.last().close()
  expect(session.state.link).toBe("lost")
  expect(framesOf(session)).toEqual([1, 2, 3])
  api.frames.mockResolvedValue({ rows: upTo(9), hasMore: false })
  await vi.advanceTimersByTimeAsync(500)
  greet()
  await settle()
  expect(session.state.link).toBe("open")
  expect(framesOf(session)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
})

it("forgets everything when another start answers: the numbers begin again", async () => {
  const { api, session, wires, greet, settle, start } = stage()
  await start()
  wires.last().close()
  api.frames.mockResolvedValue({ rows: upTo(1), hasMore: false })
  await vi.advanceTimersByTimeAsync(500)
  greet({ at: local.at + 60_000 })
  await settle()
  expect(framesOf(session)).toEqual([1])
})

it("reads the rooms only once, no matter how many events arrive together", async () => {
  const { api, wires, start } = stage()
  await start()
  api.rooms.mockClear()
  for (let i = 0; i < 50; i++) wires.last().say({ t: "rooms" })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(api.rooms).toHaveBeenCalledTimes(1)
  wires.last().say({ t: "rooms" })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(api.rooms).toHaveBeenCalledTimes(2)
})

it("keeps trying while nothing answers, and connects when a start comes up", async () => {
  const { api, session, wires } = stage()
  api.status.mockImplementationOnce(offline).mockImplementationOnce(offline)
  await session.start()
  expect(session.state).toMatchObject({ link: "lost", status: null })
  await vi.advanceTimersByTimeAsync(500 + 1_000)
  expect(api.status).toHaveBeenCalledTimes(3)
  expect(wires.all).toHaveLength(1)
})

it("asks the cloud only for what it has, with no channel, and asks again later", async () => {
  const cloud = {
    ...{ ...local, place: "cloud" as const },
    panels: ["rooms" as const, "logs" as const],
  }
  const { api, session, wires, start } = stage(cloud)
  await start()
  expect(session.state.link).toBe("open")
  expect(wires.all).toHaveLength(0)
  expect(api.frames).not.toHaveBeenCalled()
  expect(api.logs).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(api.logs).toHaveBeenCalledTimes(2)
})

it("keeps the refusal of a read, and forgets it once a read works", async () => {
  const { api, session, start } = stage()
  api.rooms.mockImplementationOnce(offline as never)
  await start()
  expect(session.state.rooms).toBeNull()
  expect(session.state.roomsError?.message).toBe("no answer")
  await session.read()
  expect(session.state).toMatchObject({ rooms, roomsError: null })
})
