import { listDurableObjectIds } from "cloudflare:test"
import { Close } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Person } from "../../src/people/person.ts"
import { show } from "../agent-peer.ts"
import { Tab } from "../conversation-peer.ts"
import { env, mockApi, refusal, room, sayAs, ticket } from "../harness.ts"
import { done, kickOut, REVOKED, someone } from "./crowd.ts"

let errors: string[]

beforeEach(() => {
  mockApi()
  errors = []
  vi.spyOn(console, "error").mockImplementation((line) => {
    errors.push(String(line))
  })
})
afterEach(() => {
  vi.restoreAllMocks()
})

const told = () => errors.map((line) => JSON.parse(line))

/** The object of this name does not answer, until `mockRestore`. */
function down(method: "enter" | "kick", name: string) {
  const real = Person.prototype[method]
  const spy = vi.spyOn(Person.prototype, method)
  spy.mockImplementation(function (this: Person, ...asked: unknown[]) {
    const { id } = Reflect.get(this, "ctx") as DurableObjectState
    if (id.name === name) throw new Error("debug fault")
    return Reflect.apply(real, this, asked)
  })
  return spy
}

test("nobody enters, the room does not even wake, and the log says why", async () => {
  const ana = someone()
  const name = room()
  const index = down("enter", ana)
  const before = (await listDurableObjectIds(env.ROOM)).length
  const token = await ticket(name, ana)
  expect(await refusal(name, token)).toEqual({
    ...{ code: Close.unavailable, reason: "index unavailable" },
  })
  expect((await listDurableObjectIds(env.ROOM)).length).toBe(before)
  expect(told()).toMatchObject([
    { ev: "index-failed", room: name, error: "Error: debug fault" },
  ])
  // The ticket was not spent: the same attempt gets in when the index is back.
  index.mockRestore()
  expect(await refusal(name, token)).toBeNull()
})

test("an agent needs both to answer", async () => {
  const [ana, agent] = [someone(), someone("agent")]
  down("enter", ana)
  const name = room()
  const token = await ticket(name, agent, { by: ana })
  expect(await refusal(name, token)).toMatchObject({ code: Close.unavailable })
  expect(await refusal(name, await ticket(name, someone()))).toBeNull()
})

test("the calls on someone's behalf answer unavailable, and those of the app itself pass", async () => {
  const [ana, agent] = [someone(), someone("agent")]
  down("enter", ana)
  const name = room()
  const said = await sayAs(name, "hi", { actor: agent, by: ana })
  expect([said.status, await said.json()]).toEqual([
    ...[503, { code: "unavailable" }],
  ])
  const who = { actor: agent, by: ana }
  expect(await show(name, who)).toEqual([503, { code: "unavailable" }])
  expect((await show(name, { ...who, ttlMs: 0 }))[0]).toBe(200)
  const notice = { actor: "system:cron", by: undefined }
  expect((await sayAs(name, "notice", notice)).status).toBe(200)
})

test("a kick that misses one name removes whoever the others find, fails, and finishes when repeated", async () => {
  const [ana, bruno] = [someone(), someone()]
  const [one, two] = [room(), room()]
  const [hers, his] = [await Tab.open(one, ana), await Tab.open(two, bruno)]
  const index = down("kick", bruno)
  const at = Date.now()
  expect(await kickOut([ana, bruno], { at })).toEqual({
    ...{ status: 503, body: { code: "unavailable" } },
  })
  expect([await hers.out(), his.closed]).toEqual([REVOKED, null])
  expect(told()).toMatchObject([{ ev: "index-failed", lost: 1 }])
  index.mockRestore()
  expect(await kickOut([ana, bruno], { at })).toEqual(done(2, 1))
  expect(await his.out()).toEqual(REVOKED)
})
