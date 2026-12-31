import { evictDurableObject } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Clients } from "../src/doc/clients.ts"
import {
  append,
  callEdit,
  DocPeer,
  editCall,
  editOn,
  hear,
  manyClients,
  roomText,
  rowsOf,
} from "./doc-peer.ts"
import {
  type FakeApi,
  inside,
  mockApi,
  stubOf,
  until,
  wiki,
} from "./harness.ts"

let api: FakeApi
let errors: ReturnType<typeof hear>
beforeEach(() => {
  api = mockApi()
  errors = hear("error")
})
afterEach(() => {
  vi.restoreAllMocks()
})

const refused = { t: "refused", block: "doc" }
const tooMany = { ...refused, code: "clients" }
const taken = { ...refused, code: "conflict" }

describe("a clientID", () => {
  test("belongs to whoever wrote with it first, and another person is refused but stays in the room", async () => {
    const name = wiki()
    const [ana, mal] = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:mal"),
    ]
    ana.type("hi")
    await mal.shows("hi")
    await ana.saved()
    const rows = await rowsOf(name)
    mal.push(editOn(mal.doc, append("invasion"), ana.doc.clientID))
    expect(await mal.refusal()).toEqual({ ...taken, n: mal.sent })
    mal.type("the next one would count on it")
    ana.type("!")
    await until(() => mal.text.includes("!"), "still reads")
    await ana.saved()
    expect(await rowsOf(name)).toBe(rows + 1)
    expect(await roomText(name)).toBe("hi!")
    expect([ana.closed, mal.closed]).toEqual([null, null])
  })

  test("of the room works for nobody", async () => {
    const name = wiki()
    const mal = await DocPeer.join(name, "user:mal")
    mal.push(editOn(mal.doc, append("invasion"), mal.page?.gen))
    expect(await mal.refusal()).toMatchObject(taken)
    expect(await roomText(name)).toBe("")
  })

  test("of another person, with the doc already saved, can come along with someone who reconnects", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("hi")
    await ana.saved()
    const bia = await DocPeer.join(name, "user:bia")
    bia.push(bia.state, "all")
    await bia.saved()
    expect([bia.refused, bia.closed]).toEqual([undefined, null])
    expect(await rowsOf(name)).toBe(4)
  })

  test("belongs to the same person in two tabs, and not to an agent of theirs", async () => {
    const name = wiki()
    const [one, two] = [await DocPeer.join(name), await DocPeer.join(name)]
    const { clientID } = one.doc
    one.type("a")
    await two.shows("a")
    two.push(editOn(two.doc, append("b"), clientID))
    await two.saved()
    await one.shows("a\nb")
    const call = editCall(editOn(one.doc, append("c"), clientID))
    expect(await callEdit(name, call)).toEqual({
      status: 409,
      body: { code: "conflict" },
    })
  })
})

describe("the new clientIDs of a person in a day", () => {
  test("are a thousand, in one message or in many, and the others keep writing", async () => {
    const name = wiki()
    const [ana, bia] = [
      await DocPeer.join(name),
      await DocPeer.join(name, "user:bia"),
    ]
    for (const from of [1_000_000, 2_000_000]) ana.push(manyClients(from, 499))
    await ana.saved()
    expect(ana.refused).toBeUndefined()
    const rows = await rowsOf(name)
    ana.push(manyClients(3_000_000, 3))
    expect(await ana.refusal()).toEqual({ ...tooMany, n: ana.sent })
    expect(await rowsOf(name)).toBe(rows)
    bia.type("hi")
    await bia.saved()
    expect([ana.closed, bia.refused, bia.closed]).toEqual([
      null,
      undefined,
      null,
    ])
  })

  test("when seventy thousand in one message, are refused without leaving an entry, or one query for each", async () => {
    const name = wiki()
    const lookups = vi.spyOn(Clients.prototype, "ownerOf")
    const mal = await DocPeer.join(name, "user:mal")
    const rows = await rowsOf(name)
    mal.push(manyClients(1_000_000, 70_000), "all")
    expect(await mal.refusal()).toMatchObject(tooMany)
    expect(lookups).not.toHaveBeenCalled()
    expect(await rowsOf(name)).toBe(rows)
  })

  test("also count those of the agents that act for them", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const call = editCall(manyClients(1_000_000, 1_000))
    expect((await callEdit(name, call)).status).toBe(200)
    ana.type("x")
    expect(await ana.refusal()).toMatchObject(tooMany)
    const other = editCall(manyClients(3_000_000, 1), { by: "user:bia" })
    expect((await callEdit(name, other)).status).toBe(200)
    const again = editCall(manyClients(2_000_000, 1))
    expect(await callEdit(name, again)).toEqual({
      status: 429,
      body: { code: "clients" },
    })
  })

  test("do not go up for someone who opens, looks and moves the cursor", async () => {
    const name = wiki()
    await DocPeer.join(name, "user:bia")
    for (let i = 0; i < 3; i++) {
      const ana = await DocPeer.join(name)
      ana.here({ cursor: i })
      if (i) ana.type("a")
      await ana.saved()
      ana.leave()
    }
    const mine = await inside(name, (sql) =>
      sql
        .exec("SELECT count(*) AS n FROM clients WHERE actor = 'user:ana'")
        .one(),
    )
    expect(mine.n).toBe(2)
  })

  test("once spent, still allow reading, and the warning comes out only once", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.type("reads")
    ana.push(manyClients(1_000_000, 999))
    await ana.saved()
    for (let i = 0; i < 3; i++) {
      const again = await DocPeer.join(name)
      expect([again.closed, again.text]).toEqual([null, "reads"])
      again.type("x")
      expect(await again.refusal()).toMatchObject(tooMany)
      expect(again.closed).toBeNull()
    }
    ana.type("!")
    await ana.saved()
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
    expect(errors(name, "too-many-clients")).toEqual([
      expect.objectContaining({ actor: "user:ana" }),
    ])
  })

  test("come back the next day, and the count is not lost if the room sleeps", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    ana.push(manyClients(1_000_000, 1_000))
    await ana.saved()
    await evictDurableObject(stubOf(name))
    const again = await DocPeer.join(name)
    again.type("x")
    expect(await again.refusal()).toMatchObject(tooMany)
    await inside(name, (sql) =>
      sql.exec("UPDATE clients SET at = at - 86400000"),
    )
    ana.type("hi")
    await ana.saved()
    expect([ana.refused, ana.closed]).toEqual([undefined, null])
  })

  test("go to the API along with the entry that brought them", async () => {
    const name = wiki()
    const ana = await DocPeer.join(name)
    const bia = await DocPeer.join(name, "user:bia")
    ana.type("hi")
    bia.type("hey")
    await Promise.all([ana.saved(), bia.saved()])
    const owners = () =>
      api
        .log(name)
        .flatMap((e) => (e.binds ?? []).map((c) => [e.actor, c] as const))
    await until(() => owners().length === 3, "delivered")
    expect(Object.fromEntries(owners())).toEqual({
      "system:realtime": ana.page?.gen,
      "user:ana": ana.doc.clientID,
      "user:bia": bia.doc.clientID,
    })
  })
})
