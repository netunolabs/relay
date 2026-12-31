import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { MAX_TICKET_MS } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { hasten, peopleIn } from "./agent-peer.ts"
import {
  agentWrites,
  append,
  authors,
  callEdit,
  DocPeer,
  docOf,
  editCall,
  editOn,
  erasing,
  FIELD,
  limits,
  pageWith,
  replay,
  roomText,
  rowsOf,
  textOf,
  Y,
} from "./doc-peer.ts"
import {
  type FakeApi,
  info,
  inside,
  internal,
  kick,
  mockApi,
  StoppedMeter,
  stubOf,
  tweak,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const AGENT = "agent:writer"

const opsOf = (name: string) =>
  inside(name, (sql) => sql.exec("SELECT op FROM ops").toArray().length)

describe("an edit through the API", () => {
  test("shows up for whoever is on the page, and the entry says who wrote and for whom", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    expect(await agentWrites(name, "text", { by: "user:bia" })).toEqual({
      status: 200,
      body: { seq: 5 },
    })
    await ana.shows("hi\ntext")
    const agent = await DocPeer.join(name, AGENT, {
      claims: { by: "user:caio" },
    })
    agent.type("!")
    await agent.saved()
    await until(() => api.log(name).length === 6, "delivered")
    expect(api.log(name).map((e) => [e.kind, e.actor, e.by])).toEqual([
      ["update", "system:realtime", null],
      ["update", "system:realtime", null],
      ["update", "user:ana", null],
      ["update", "user:ana", null],
      ["update", AGENT, "user:bia"],
      ["update", AGENT, "user:caio"],
    ])
    expect(authors(api.log(name))).toEqual({
      "user:ana": "hi",
      [AGENT]: "text!",
    })
  })

  test("from a person carries no `by`, and does not show them in presence", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const mine = { actor: "user:bia", by: undefined }
    expect((await agentWrites(name, "imported", mine)).status).toBe(200)
    await ana.shows("\nimported")
    await wait(60)
    expect([...ana.people.values()].map((p) => p.actor)).toEqual(["user:ana"])
    await until(() => api.log(name).length === 3, "delivered")
    expect(api.log(name)[2]).toMatchObject({ actor: "user:bia", by: null })
  })

  test("replaces, deletes and formats through the same call", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("it looks old")
    await ana.saved()
    const update = editOn(await docOf(name), (doc) => {
      const body = (doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(
        0,
      ) as Y.XmlText
      body.delete(9, 3)
      body.insert(9, "new", { bold: true })
    })
    expect((await callEdit(name, editCall(update))).status).toBe(200)
    await ana.shows("it looks <bold>new</bold>")
  })

  test("made on a state that has already changed joins what got in meanwhile", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const old = await docOf(name)
    ana.type("hi")
    await ana.saved()
    const call = editCall(editOn(old, append("from the agent")))
    expect((await callEdit(name, call)).status).toBe(200)
    await ana.shows("hi\nfrom the agent")
  })
})

describe("the same op", () => {
  test("writes once and returns the same entry, even after the room sleeps", async () => {
    const name = wiki()
    const call = editCall(editOn(await docOf(name), append("text")))
    const { body } = await callEdit(name, call)
    expect(body).toEqual({ seq: 2 })
    const rows = await rowsOf(name)
    const again = { status: 200, body: { seq: 2, repeated: true } }
    expect(await callEdit(name, call)).toEqual(again)
    await evictDurableObject(stubOf(name))
    const other = editOn(await docOf(name), append("other"))
    expect(await callEdit(name, editCall(other, { op: call.op }))).toEqual(
      again,
    )
    expect(await rowsOf(name)).toBe(rows)
    expect(await roomText(name)).toBe("text")
  })

  test("and a different one with the same edit: the edit is not written twice", async () => {
    const name = wiki()
    const call = editCall(editOn(await docOf(name), append("text")))
    await callEdit(name, call)
    const again = await callEdit(name, { ...call, op: "other" })
    expect(again).toEqual({ status: 200, body: { seq: 2 } })
    expect(await rowsOf(name)).toBe(2)
  })

  test("is forgotten after a day", async () => {
    const name = wiki()
    await agentWrites(name, "one")
    await limits(name, { compactMs: 0 })
    await inside(name, (sql) => sql.exec("UPDATE ops SET at = at - 90000000"))
    await agentWrites(name, "two")
    await until(async () => (await opsOf(name)) === 1, "forgotten")
  })
})

describe("an edit that is no good", () => {
  test("when malformed answers 400 and writes nothing", async () => {
    const name = wiki()
    const good = editCall(editOn(await docOf(name), append("x")))
    const cases: [code: string, change: object][] = [
      ["bad_request", { op: "" }],
      ["bad_request", { actor: "system:realtime" }],
      ["bad_request", { by: undefined }],
      ["bad_request", { iat: Date.now() + 3_600_000 }],
      ["bad_request", { editor: -1 }],
      ["malformed", { update: "not base64" }],
      ["malformed", { update: btoa("not from Yjs") }],
    ]
    for (const [code, change] of cases)
      expect(await callEdit(name, { ...good, ...change })).toEqual({
        status: 400,
        body: { code },
      })
    expect([await rowsOf(name), await opsOf(name)]).toEqual([1, 0])
    expect((await callEdit(name, good)).status).toBe(200)
  })

  test("that depends on what the room does not have answers 409, and nothing of it is left waiting", async () => {
    const name = wiki()
    const doc = pageWith("a")
    const call = editCall(editOn(doc, append("b"), doc.clientID))
    const gap = { status: 409, body: { code: "gap" } }
    expect(await callEdit(name, call)).toEqual(gap)
    expect(await callEdit(name, editCall(erasing(77, [[0, 1]])))).toEqual(gap)
    const ana = await DocPeer.join(name)
    ana.push(Y.encodeStateAsUpdate(doc), "all")
    await ana.saved()
    expect(await roomText(name)).toBe("a")
  })

  test("from an old version of the editor answers 409", async () => {
    const name = wiki()
    await internal(name, "editor", { editor: 5 })
    expect(await agentWrites(name, "x", { editor: 4 })).toEqual({
      status: 409,
      body: { code: "outdated" },
    })
    expect((await agentWrites(name, "x", { editor: 5 })).status).toBe(200)
  })

  test("above the pace answers 429, and spends that of the person the agent acts for", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia")
    const meter = new StoppedMeter({ messages: 0.4, bytes: 1_000_000 })
    await tweak(name, { meter })
    for (const status of [200, 200, 429])
      expect((await agentWrites(name, "x")).status).toBe(status)
    const other = await agentWrites(name, "x", { by: "user:bia" })
    expect(other.status).toBe(200)
    expect([ana.closed, bia.closed]).toEqual([null, null])
  })
})

describe("an edit read before a kick", () => {
  const names = ["user:ana", AGENT, "*"]

  test.each(names)(
    "of %s is refused, and one read after it passes",
    async (who) => {
      const name = wiki()
      const bia = await DocPeer.join(name, "user:bia")
      const at = Date.now()
      await kick(name, who, at)
      const rows = await rowsOf(name)
      const late = await agentWrites(name, "late", { iat: at - 1 })
      expect(late).toEqual({ status: 403, body: { code: "revoked" } })
      expect(await rowsOf(name)).toBe(rows)
      const next = await agentWrites(name, "new", { iat: at + 1 })
      expect(next.status).toBe(200)
      expect(await roomText(name)).toBe("new")
      if (who === "*") await bia.out()
      else expect(bia.closed).toBeNull()
    },
  )

  test("of another person, another agent or a session, passes", async () => {
    const name = wiki()
    const iat = Date.now()
    for (const who of ["user:bia", "agent:reviewer", "session:ana"])
      await kick(name, who)
    expect((await agentWrites(name, "text", { iat })).status).toBe(200)
  })

  test("longer ago than a ticket lasts, is refused", async () => {
    const name = wiki()
    const old = Date.now() - MAX_TICKET_MS - 60_000
    expect(await agentWrites(name, "late", { iat: old })).toEqual({
      status: 403,
      body: { code: "expired" },
    })
  })
})

describe("the agent in presence", () => {
  const cursor = { anchor: 1, head: 2 }
  const agentIn = (peer: DocPeer) =>
    [...peer.people.values()].find((p) => p.actor === AGENT)

  test("shows up with the state the API sent, for those there and for those who arrive", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    await agentWrites(name, "one", { presence: cursor })
    const face = await until(() => agentIn(ana), "agent")
    expect(face).toMatchObject({
      by: "user:ana",
      name: "Writer",
      state: cursor,
    })
    await agentWrites(name, "two", { presence: { head: 9 } })
    await until(() => agentIn(ana)?.state !== face.state, "moved")
    expect(agentIn(ana)).toMatchObject({
      ...{ id: face.id, state: { ...cursor, head: 9 } },
    })
    const bia = await DocPeer.join(name, "user:bia")
    expect(agentIn(bia)?.id).toBe(face.id)
  })

  test("vanishes some time after the last edit", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    await limits(name, { guestMs: 60_000 })
    await agentWrites(name, "one")
    await until(() => agentIn(ana), "agent")
    await hasten(name, 40_000)
    await agentWrites(name, "two")
    await hasten(name, 40_000)
    expect(await peopleIn(name)).toContainEqual(agentIn(ana))
    await hasten(name, 19_900)
    // The room plans again: the alarm it had is from before the haste.
    await runDurableObjectAlarm(stubOf(name))
    await until(() => !agentIn(ana), "gone")
  })

  test.each([AGENT, "user:ana", "*"])(
    "vanishes at once if %s is kicked",
    async (who) => {
      const name = wiki()
      const bia = await DocPeer.join(name, "user:bia")
      await agentWrites(name, "one")
      await until(() => agentIn(bia), "agent")
      await kick(name, who)
      await until(() => !agentIn(bia) || bia.closed, "gone")
      const caio = await DocPeer.join(name, "user:caio")
      expect(agentIn(caio)).toBeUndefined()
    },
  )

  test("stays, if the kick is of another person or from before the permission", async () => {
    const name = wiki()
    const bia = await DocPeer.join(name, "user:bia")
    const iat = Date.now()
    await agentWrites(name, "one", { iat })
    await until(() => agentIn(bia), "agent")
    await kick(name, "user:ana", iat - 1)
    await kick(name, "user:caio")
    await wait(50)
    expect(agentIn(bia)).toBeDefined()
  })

  test("does not hold the room: with nobody in it, the room goes cold", async () => {
    const name = wiki()
    await agentWrites(name, "one")
    await until(async () => (await info(name)).pending === 0, "delivered")
    const { expired } = (await (await internal(name, "expire")).json()) as {
      expired: boolean
    }
    expect(expired).toBe(true)
    expect(textOf(replay(api.log(name)))).toBe("one")
  })
})
