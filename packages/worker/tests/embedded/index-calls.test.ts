import { beforeEach, describe, expect, test } from "vitest"
import { show } from "../agent-peer.ts"
import { Tab } from "../conversation-peer.ts"
import { editCall } from "../doc-peer.ts"
import { internal, mockApi, room, sayAs } from "../harness.ts"
import { done, kickOut, roomsOf, someone } from "./crowd.ts"

beforeEach(() => {
  mockApi()
})

const REFUSED = [403, { code: "revoked" }]
const said = async (asked: Promise<Response>) => {
  const res = await asked
  return [res.status, await res.json()]
}

/** The three calls that the app makes on someone's behalf. */
const CALLS = [
  [
    "message",
    (name: string, who: object) => said(sayAs(name, "hi", { ...who })),
  ],
  [
    "edit",
    (name: string, who: object) => {
      const asked = { ...editCall(new Uint8Array([0, 0])), ...who }
      return said(internal(name, "edit", asked))
    },
  ],
  ["presence", (name: string, who: object) => show(name, who)],
] as const

describe.each(CALLS)("the call `%s`", (_, call) => {
  test("on behalf of a kicked person is refused, in a room that the kick did not know", async () => {
    const [ana, agent] = [someone(), someone("agent")]
    const at = Date.now()
    await kickOut(ana, { at })
    const who = { actor: agent, by: ana }
    expect(await call(room(), { ...who, iat: at })).toEqual(REFUSED)
    const [status, body] = await call(room(), { ...who, iat: at + 1 })
    expect([status, body]).not.toEqual(REFUSED)
  })

  test("of a kicked agent too, whoever the person is", async () => {
    const [ana, agent] = [someone(), someone("agent")]
    const at = Date.now()
    await kickOut(agent, { at })
    const who = { actor: agent, by: ana, iat: at }
    expect(await call(room(), who)).toEqual(REFUSED)
  })

  test("notes the room for both, and the next kick goes through it", async () => {
    const [ana, agent] = [someone(), someone("agent")]
    const name = room()
    await call(name, { actor: agent, by: ana, iat: Date.now() })
    for (const one of [ana, agent])
      expect(Object.keys(await roomsOf(one))).toEqual([name])
    expect(await kickOut(ana)).toEqual(done(1, 0))
  })

  test("when invalid, is refused by the room, and the index notes nothing", async () => {
    const [ana, agent] = [someone(), someone("agent")]
    const [status] = await call(room(), { actor: agent, by: ana, iat: 1 })
    expect([status, await roomsOf(ana)]).toEqual([400, {}])
  })
})

test("a message from a person, with nobody behind it, also goes through the index", async () => {
  const ana = someone()
  const name = room()
  const iat = Date.now()
  const hers = { actor: ana, by: undefined, iat }
  expect((await sayAs(name, "hi", hers)).status).toBe(200)
  expect(Object.keys(await roomsOf(ana))).toEqual([name])
  await kickOut(ana, { at: iat })
  expect(await said(sayAs(room(), "hi", hers))).toEqual(REFUSED)
})

test("the app itself has no object: what counts is the person it speaks for", async () => {
  const [ana, app] = [someone(), `system:${crypto.randomUUID()}`]
  const name = room()
  expect((await sayAs(name, "hi", { actor: app, by: ana })).status).toBe(200)
  expect(await roomsOf(app)).toEqual({})
  expect(Object.keys(await roomsOf(ana))).toEqual([name])
})

test("taking an already kicked agent off the screen is not refused", async () => {
  const [ana, agent] = [someone(), someone("agent")]
  const name = room()
  const who = { actor: agent, by: ana, iat: Date.now() }
  await kickOut(agent, { at: who.iat })
  expect(await show(name, who)).toEqual(REFUSED)
  expect(await show(name, { ...who, ttlMs: 0 })).toEqual([200, { ok: true }])
})

test("the kick takes off the screen the agent that only the app showed", async () => {
  const [ana, agent] = [someone(), someone("agent")]
  const name = room()
  const bruno = await Tab.open(name, someone())
  await show(name, { actor: agent, by: ana })
  expect(await kickOut(ana)).toEqual(done(1, 0))
  const res = await internal(name, "people")
  const { people } = (await res.json()) as { people: { actor: string }[] }
  expect(people).toHaveLength(1)
  expect(bruno.closed).toBeNull()
})
