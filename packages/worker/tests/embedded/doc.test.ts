import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { DOC } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Archive } from "../../src/archive/archive.ts"
import {
  authors,
  cool,
  DocPeer,
  hear,
  limits,
  NEVER,
  opensInOrder,
  pace,
  pair,
  replay,
  roomText,
  snapshotIn,
  textOf,
} from "../doc-peer.ts"
import {
  abort,
  expire,
  info,
  inside,
  mockApi,
  room,
  stubOf,
  until,
} from "../harness.ts"
import { delivered, keptOf } from "./shelf.ts"

beforeEach(() => {
  mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const SOON = { compactMs: 0 }

/** The archive has a snapshot with everything the room has. */
const covered = (name: string) =>
  until(async () => {
    const { seq, pending } = await info(name, DOC)
    return pending === 0 && (await snapshotIn(name)).sent === seq
  }, "covered")

async function writer(name: string, text: string) {
  const ana = await DocPeer.join(name)
  ana.type(text)
  await ana.saved()
  return ana
}

describe("a doc", () => {
  test("goes cold and comes back from the archive, with each character by its author", async () => {
    const name = room()
    const ana = await writer(name, "hi")
    await delivered(name, DOC)
    ana.leave()
    await cool(name)
    const bruno = await DocPeer.join(name, "user:bruno")
    expect(bruno.text).toBe("hi")
    bruno.type("!")
    await bruno.saved()
    await delivered(name, DOC)
    const { rows, snapshot } = await keptOf(name, DOC)
    expect(snapshot).toBeNull()
    expect(textOf(replay(rows))).toBe("hi!")
    expect(authors(rows)).toMatchObject({ "user:ana": "hi", "user:bruno": "!" })
  })

  test("with a snapshot, prunes the entries and comes back from it, with the clientIDs of their owners", async () => {
    const name = room()
    const ana = await writer(name, "hi")
    await limits(name, SOON)
    await covered(name)
    const { last, rows, snapshot, clients } = await keptOf(name, DOC)
    expect(rows).toEqual([])
    expect(snapshot?.upto).toBe(last)
    expect(clients).toContainEqual([ana.doc.clientID, "user:ana"])
    const { clientID } = ana.doc
    ana.leave()
    await cool(name)
    const bruno = await DocPeer.join(name, "user:bruno")
    expect(bruno.text).toBe("hi")
    bruno.type("!")
    await bruno.saved()
    const eve = await DocPeer.join(name, "user:eve")
    eve.doc.clientID = clientID
    eve.type("x")
    expect(await eve.refusal()).toMatchObject({ code: "conflict" })
    expect(await roomText(name)).toBe("hi!")
  })
})

test("the archive gets one entry per author and interval, and a crash neither loses nor repeats it", async () => {
  const name = room()
  const [ana, bia] = await pair(name)
  const { last } = await keptOf(name, DOC)
  ana.type("cde")
  await bia.shows("abcde")
  await abort(name)
  // Before saving: nothing arrived, and the author gives it back.
  expect(await roomText(name)).toBe("ab")
  await ana.out()
  const back = await ana.back()
  await back.ready()
  await pace(name, NEVER)
  back.type("fgh")
  back.save()
  await back.saved()
  // After saving and before delivering.
  await abort(name)
  await expire(name)
  const { rows } = await keptOf(name, DOC)
  // The first character of a new clientID goes alone.
  const written = rows.slice(last).map((row) => authors([row]))
  expect(written).toEqual(["cde", "f", "gh"].map((t) => ({ "user:ana": t })))
  expect(rows.map((e) => e.seq)).toEqual(rows.map((_, i) => i + 1))
  expect(opensInOrder(rows)).toBe(true)
  expect(textOf(replay(rows))).toBe("abcdefgh")
})

test("a snapshot that the archive does not keep is repeated, and the doc goes on", async () => {
  const name = room()
  const warned = hear("warn")
  const snapshot = vi
    .spyOn(Archive.prototype, "snapshot")
    .mockImplementation(() => {
      throw new Error("debug fault")
    })
  const ana = await writer(name, "hi")
  await limits(name, SOON)
  await until(() => warned(name, "snapshot-retry").length, "a failure")
  expect(warned(name, "snapshot-retry")[0]).toMatchObject({
    ...{ reason: "Error: debug fault", attempts: 1 },
  })
  expect((await keptOf(name, DOC)).snapshot).toBeNull()
  ana.type("!")
  await ana.saved()
  snapshot.mockRestore()
  await until(async () => {
    await inside(name, (_, state) => state.storage.setAlarm(Date.now() + 1))
    return (await keptOf(name, DOC)).snapshot
  }, "kept in the end")
})

test("a snapshot ahead of the archive's entries does not count as kept", async () => {
  const name = room()
  const warned = hear("warn")
  vi.spyOn(Archive.prototype, "snapshot").mockReturnValue(null)
  await writer(name, "hi")
  await limits(name, SOON)
  await until(() => warned(name, "snapshot-retry").length, "a refusal")
  expect(warned(name, "snapshot-retry")[0]).toMatchObject({
    ...{ reason: "the snapshot is ahead of the entries", attempts: 1 },
  })
  expect((await keptOf(name, DOC)).snapshot).toBeNull()
})

test("a room that went back in time stops, and what the archive has stays in place", async () => {
  const name = room()
  await writer(name, "hi")
  await limits(name, SOON)
  await covered(name)
  const before = await keptOf(name, DOC)
  const failed = hear("error")
  await inside(name, (sql) =>
    sql.exec(
      "UPDATE meta SET v = json_set(v, '$[3]', 0) WHERE k GLOB '*.spent'",
    ),
  )
  await evictDurableObject(stubOf(name))
  const { seq } = await info(name, DOC)
  await runDurableObjectAlarm(stubOf(name))
  await until(() => failed(name, "outbox-stopped").length, "stopped")
  expect(failed(name, "outbox-stopped")).toMatchObject([
    { block: DOC, acked: 0, seq },
  ])
  expect(await keptOf(name, DOC)).toEqual(before)
  expect(await roomText(name)).toBe("hi")
})
