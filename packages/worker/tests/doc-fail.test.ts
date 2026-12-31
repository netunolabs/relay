import { Close, DOC, packOpen } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { Doc } from "../src/doc/doc.ts"
import { Log } from "../src/room/log.ts"
import {
  agentWrites,
  append,
  callEdit,
  DocPeer,
  delivered,
  docOf,
  editCall,
  editOn,
  hear,
  limits,
  replay,
  roomText,
  rowsOf,
  stateOf,
  textOf,
  within,
} from "./doc-peer.ts"
import {
  abort,
  type FakeApi,
  info,
  mockApi,
  until,
  wait,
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

/**
 * The disk fills up while saving the entry that passes this test, with the entry already written.
 */
async function fullDisk(
  name: string,
  at: (kind: string, actor: string) => boolean = () => true,
) {
  const append: Log["append"] = function (this: Log, ...row) {
    const seq = Log.prototype.append.apply(this, row)
    if (at(row[0], row[1].sub)) throw new Error("the disk is full")
    return seq
  }
  await within(name, ({ log }) => void Object.assign(log, { append }))
  return () =>
    within(name, ({ log }) => void Reflect.deleteProperty(log, "append"))
}

const failed = { code: Close.unavailable, reason: "write failed" }

async function pair(name: string) {
  const ana = await DocPeer.join(name)
  const bia = await DocPeer.join(name, "user:bia")
  ana.type("first")
  await bia.shows("first")
  await ana.saved()
  return [ana, bia] as const
}

describe("an edit that the database does not save", () => {
  test("does not count as saved for anyone, and whoever wrote it comes back with it", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const rows = await rowsOf(name)
    const mend = await fullDisk(name)
    ana.type("!")
    await bia.shows("first!")
    expect(await ana.out()).toEqual(failed)
    expect(ana.savedUpTo).toBeLessThan(ana.sent)
    await until(() => bia.asked === 2, "asked again")
    expect(await rowsOf(name)).toBe(rows)
    expect(await roomText(name)).toBe("first")
    await mend()
    // Around a character that the room lost: it waits for it.
    bia.type("?")
    await until(() => bia.asked === 3, "waits")
    const back = await ana.back()
    await back.ready()
    await bia.saved()
    expect([back.text, bia.text, bia.closed]).toEqual([
      ...["first!?", "first!?", null],
    ])
    expect(await roomText(name)).toBe("first!?")
    await delivered(name)
    expect(textOf(replay(api.log(name)))).toBe("first!?")
    expect(errors(name, "write-failed")).toHaveLength(1)
  })

  test("goes away whole, with the cleanup entry that it caused", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    bia.held = []
    ana.body.format(0, 5, { bold: true })
    bia.body.delete(0, 5)
    await ana.saved()
    const rows = await rowsOf(name)
    await fullDisk(name, (_, actor) => actor === "system:realtime")
    bia.release()
    expect(await bia.out()).toEqual(failed)
    expect(await rowsOf(name)).toBe(rows)
    expect(await roomText(name)).toBe("first")
  })

  test("does not take the editor's new version along either", async () => {
    const name = wiki()
    const [, bia] = await pair(name)
    const caio = await DocPeer.join(name, "user:caio", { editor: 9 })
    await fullDisk(name, (kind) => kind === "update")
    caio.type("!")
    expect(await caio.out()).toEqual(failed)
    expect(bia.pages).toHaveLength(1)
    expect((await stateOf(name)).editor).toBe(0)
    await abort(name)
    expect((await stateOf(name)).editor).toBe(0)
  })

  test("through the API, answers 503, and the same op writes when the database is back", async () => {
    const name = wiki()
    const [ana] = await pair(name)
    const call = editCall(editOn(await docOf(name), append("from the agent")))
    const mend = await fullDisk(name)
    expect(await callEdit(name, call)).toEqual({
      status: 503,
      body: { code: "unavailable" },
    })
    await mend()
    expect(await callEdit(name, call)).toEqual({
      status: 200,
      body: { seq: (await info(name)).seq },
    })
    await ana.shows("first\nfrom the agent")
  })
})

describe("an edit that breaks Yjs", () => {
  /** Yjs stops midway, with the edit already in the document. */
  const breakYjs = (name: string) =>
    within(name, (o) => {
      const { page: broken } = o
      const apply = broken.apply.bind(broken)
      broken.apply = (...edit) => {
        apply(...edit)
        throw new Error("it broke")
      }
    })

  test("is undone, and the page is rebuilt from the database without it", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    await breakYjs(name)
    ana.type("!")
    expect(await ana.out()).toEqual(failed)
    expect(await roomText(name)).toBe("first")
    bia.type("?")
    await bia.saved()
    expect(await roomText(name)).toBe("first?")
    expect((await agentWrites(name, "continue")).status).toBe(200)
  })
})

describe("an open that fails", () => {
  test("after the room gets into the document, enters again with the same number", async () => {
    const name = wiki()
    const proto = Doc.prototype as unknown as { founded(): void }
    const enter = proto.founded
    vi.spyOn(proto, "founded").mockImplementationOnce(function (this: Doc) {
      enter.call(this)
      throw new Error("the disk is full")
    })
    const ana = await DocPeer.open(name, "user:ana")
    const shut = () => ana.json.find((f) => f.t === "shut")
    await until(shut, "shut")
    expect(shut()).toEqual({ t: "shut", block: DOC, code: "unavailable" })
    expect(await rowsOf(name)).toBe(0)
    // For a second the room refuses without asking the API again.
    await wait(1_100)
    const vector = new Uint8Array([0])
    ana.send(packOpen({ n: 2, editor: 0, vector }))
    await ana.ready()
    await until(() => api.log(name).length === 2, "delivered")
    expect(api.log(name)[0]).toMatchObject({ seq: 1, binds: [ana.page?.gen] })
    expect(await info(name)).toMatchObject({ seq: 2, stopped: null })
    expect(ana.closed).toBeNull()
  })
})

describe("a chore that fails", () => {
  test("does not hold the edits or their delivery", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    await within(name, (o) => {
      o.page.text = () => {
        throw new RangeError("Maximum call stack size exceeded")
      }
    })
    await limits(name, { compactMs: 0 })
    ana.type("!")
    await until(() => errors(name, "chore-failed").length, "chore failed")
    ana.type("?")
    await bia.shows("first!?")
    await delivered(name)
    await wait(200)
    expect(errors(name, "chore-failed")).toHaveLength(1)
    expect(ana.closed).toBeNull()
  })
})
