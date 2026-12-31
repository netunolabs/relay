import { runDurableObjectAlarm } from "cloudflare:test"
import { Close, DOC, packOpen } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import * as Y from "yjs"
import {
  agentWrites,
  append,
  cool,
  DocPeer,
  editOn,
  limits,
  pace,
  pair,
  roomText,
  rowsOf,
  snapshotIn,
  within,
} from "./doc-peer.ts"
import {
  expire,
  type FakeApi,
  info,
  infoOf,
  inside,
  kick,
  mockApi,
  Peer,
  stubOf,
  tweak,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  for (const level of ["info", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

const waiting = (name: string) => within(name, (o) => o.unsaved.size)

/** The deliveries stay in flight until the test lets them go. */
function holdSync() {
  const { promise, resolve } = Promise.withResolvers<void>()
  const real = api.handle.bind(api)
  const held = { count: 0, release: resolve }
  api.handle = async (request) => {
    held.count++
    await promise
    return real(request)
  }
  return held
}

describe("`saved`", () => {
  test("comes after the save, for everyone with the doc open, each with their own number", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    const other = await Peer.open(name, "user:caio")
    const count = () => [ana, bia, leo].map((p) => p.saves.length)
    const before = count()
    ana.type("cde")
    for (const peer of [bia, leo]) await peer.shows("abcde")
    await wait(100)
    expect(count()).toEqual(before)
    expect(ana.isSaved).toBe(false)
    ana.save()
    await until(
      () => count().every((n, i) => n > (before[i] ?? 0)),
      "all heard",
    )
    expect(count()).toEqual(before.map((n) => n + 1))
    expect([ana, bia, leo].map((p) => p.saves.at(-1))).toEqual([
      ...[ana.sent, bia.sent, 0],
    ])
    const mine = ana.doc.clientID
    expect([bia, leo].map((p) => p.sure.get(mine))).toEqual([4, 4])
    expect(other.frames.map((f) => f.t)).not.toContain("saved")
  })

  test("does not wait for the API, even with a delivery that does not come back", async () => {
    const name = wiki()
    const [ana] = await pair(name, 100)
    const { acked } = await info(name, DOC)
    const deliveries = holdSync()
    ana.type("c")
    await until(() => deliveries.count, "in flight")
    for (const letter of "defg") {
      ana.type(letter)
      await ana.saved()
    }
    expect((await info(name, DOC)).acked).toBe(acked)
    deliveries.release()
  })

  test("comes when the tab asks for it, also if only a read-only person asks", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("c")
    await bia.shows("abc")
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    await ana.saved()
    ana.type("d")
    await leo.shows("abcd")
    const rows = await rowsOf(name)
    leo.save()
    await ana.saved()
    leo.save()
    leo.save()
    await leo.shows("abcd")
    expect(await rowsOf(name)).toBe(rows + 1)
    expect(leo.closed).toBeNull()
  })

  test("does not come for someone who asks without the doc open, and they stay in the room", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const caio = await Peer.open(name, "user:caio")
    ana.type("c")
    await bia.shows("abc")
    caio.send({ t: "save" })
    caio.here({ at: 1 })
    await until(() => [...ana.people.values()].some((p) => p.state), "here")
    expect([await waiting(name), caio.closed]).toEqual([1, null])
  })

  test("comes with any message, if the alarm is late", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("c")
    await bia.shows("abc")
    await pace(name, 1)
    await wait(5)
    expect(ana.isSaved).toBe(false)
    bia.here({ at: 1 })
    await ana.saved()
  })

  test("starts counting over when the doc is opened again on the same connection", async () => {
    const name = wiki()
    const [ana] = await pair(name)
    ana.type("cde")
    ana.answersAsk = false
    ana.send(JSON.stringify({ t: "close", block: DOC }))
    await ana.saved()
    const vector = Y.encodeStateVector(ana.doc)
    const asked = ana.asked
    ana.send(packOpen({ n: 9, editor: 0, vector }))
    await until(() => ana.asked > asked, "asked")
    ana.saves.length = 0
    ana.sent = 0
    ana.push(ana.state, "all")
    await ana.saved()
    expect(ana.saves).toEqual([1])
  })
})

describe("before someone leaves, what they sent is saved and they hear it", () => {
  const sweepOld = (name: string) =>
    inside(name, (_, state) => {
      for (const ws of state.getWebSockets("user:ana"))
        ws.serializeAttachment({ ...ws.deserializeAttachment(), until: 1 })
    }).then(() => runDurableObjectAlarm(stubOf(name)))

  const cases: [string, (name: string, ana: DocPeer) => unknown, number][] = [
    ["kicked", (name) => kick(name, "user:ana"), Close.kicked],
    ["with a connection that is too old", sweepOld, Close.bad_ticket],
    [
      "with a frame that cannot be read",
      (_, ana) => ana.send("{"),
      Close.bad_message,
    ],
  ]
  test.each(cases)("%s", async (_, act, code) => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("cde")
    await bia.shows("abcde")
    expect(ana.isSaved).toBe(false)
    await act(name, ana)
    expect(await ana.out()).toMatchObject({ code })
    expect(ana.savedUpTo).toBe(ana.sent)
    expect(await roomText(name)).toBe("abcde")
  })

  test("closing the tab, and the others hear it too", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const caio = await DocPeer.join(name, "user:caio")
    const heard = () => [bia, caio].map((p) => p.sure.get(ana.doc.clientID))
    ana.type("cde")
    await caio.shows("abcde")
    expect(heard()).toEqual([1, 1])
    const rows = await rowsOf(name)
    ana.leave()
    await until(() => heard().every((clock) => clock === 4), "all heard")
    expect(await rowsOf(name)).toBe(rows + 1)
    expect((await infoOf(name)).connections).toBe(2)
  })

  test("closing only the doc", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("c")
    await bia.shows("abc")
    ana.send(JSON.stringify({ t: "close", block: DOC }))
    await ana.saved()
    expect(ana.closed).toBeNull()
  })

  test("losing the right to write, and what they send after that does not count as saved", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const caio = await DocPeer.join(name, "user:caio", { editor: 9 })
    ana.type("cd")
    await bia.shows("abcd")
    ana.heard.length = 0
    caio.type("!")
    await until(() => ana.page?.write === false, "read only")
    await until(() => ana.heard.length > 3, "all heard")
    expect(ana.text).toBe("abcd!")
    expect(ana.heard).toEqual(["saved", "doc", "edit", "saved"])
    expect(ana.savedUpTo).toBe(ana.sent)
    ana.type("?")
    await wait(100)
    expect(ana.isSaved).toBe(false)
    expect(await roomText(name)).toBe("abcd!")
  })

  test("refused, and nothing they sent after that gets in", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("cd")
    await bia.shows("abcd")
    ana.heard.length = 0
    const eve = editOn(ana.doc, append("from another"), bia.doc.clientID)
    ana.push(eve)
    expect(await ana.refusal()).toMatchObject({
      ...{ code: "conflict", n: ana.sent },
    })
    expect(ana.heard).toEqual(["saved", "refused"])
    expect(ana.savedUpTo).toBe(ana.sent - 1)
    bia.type("e")
    bia.save()
    await bia.saved()
    await ana.shows("abcde")
    expect(ana.heard).toEqual(["saved", "refused", "edit"])
  })
})

describe("nothing waits in memory when the room", () => {
  const cases: [string, (name: string) => Promise<unknown>][] = [
    ["returns the state", roomText],
    [
      "gets an edit through the API",
      (name) => agentWrites(name, "from the agent"),
    ],
    ["opens the doc for someone", (name) => DocPeer.join(name, "user:caio")],
    ["is asked to go cold", expire],
  ]
  test.each(cases)("%s", async (_, act) => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("c")
    await bia.shows("abc")
    expect(await waiting(name)).toBe(1)
    await act(name)
    await ana.saved()
    expect(await waiting(name)).toBe(0)
  })

  test("takes a snapshot", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.type("c")
    await bia.shows("abc")
    const rows = await rowsOf(name)
    await limits(name, { compactMs: 0 })
    await until(async () => (await snapshotIn(name)).upto > rows, "snapshot")
    expect(await waiting(name)).toBe(0)
    await ana.saved()
  })

  test("goes cold for good, and the API has everything", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    bia.leave()
    ana.type("cde")
    ana.leave()
    await until(async () => !(await infoOf(name)).connections, "alone")
    await cool(name)
    const back = await DocPeer.join(name, "user:caio")
    expect(back.text).toBe("abcde")
  })

  test("and it does not go cold with what arrived during the last delivery from someone who already left", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const arrived = () => until(() => waiting(name), "arrived")
    bia.leave()
    ana.type("c")
    await arrived()
    const deliveries = holdSync()
    const cold = expire(name)
    await until(() => deliveries.count, "in flight")
    // The runtime forgets a connection that closes before it delivers that connection's last
    // messages.
    await tweak(name, { sockets: () => [] })
    ana.type("d")
    await arrived()
    deliveries.release()
    expect(await cold).toMatchObject({ expired: false })
    expect(await roomText(name)).toBe("abcd")
  })
})
