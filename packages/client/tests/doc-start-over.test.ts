import { type EditRefusal, MAX_EDIT_BYTES } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test } from "vitest"
import type * as Y from "yjs"
import { copiesOf, copyName } from "./broken-disk.ts"
import { FakeRoom, textOf } from "./doc-room.ts"
import {
  adding,
  block,
  bodyOf,
  breaking,
  erasing,
  pass,
  replacing,
  setUp,
  Tab,
  tearDown,
  typing,
  until,
} from "./doc-tab.ts"

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(tearDown)

const open = (person: string) => Tab.open(room, person)
const pair = () => Promise.all([open("ana"), open("bruno")])

/** Writes offline, and only then does the API change the access. */
async function offlineThen(tab: Tab, access: "read" | "not_found") {
  await pass(50)
  tab.goOffline()
  return () => {
    room.grant(tab.person, access)
    tab.goOnline()
  }
}

test("whoever loses the doc no longer sees it, and the copy leaves the browser", async () => {
  const [ana, bruno] = await pair()
  bruno.type("from Bruno ")
  await bruno.saves()
  expect(await copiesOf(room)).toHaveLength(2)
  const { doc } = bruno
  room.grant("user:bruno", "not_found")
  await until(() => bruno.phase === "closed:not_found", "leave")
  expect(bruno.view).toMatchObject({ doc: null, provider: null })
  expect(bruno.isReady).toBe(false)
  ana.type("secret")
  await ana.saves()
  expect(textOf(doc)).not.toContain("secret")
  expect(bruno.view.unmerged).toEqual([])
  expect(await copiesOf(room)).toEqual([copyName(room, "ana")])
  expect(ana.wires).toHaveLength(1)
})

test("whoever loses the doc with something to send gets only that, until they discard it", async () => {
  const [ana, bruno] = await pair()
  ana.type("text of the page ")
  await bruno.sees("text of the page")
  const lose = await offlineThen(bruno, "not_found")
  bruno.type("written offline")
  lose()
  await until(() => bruno.phase === "closed:not_found", "leave")
  await bruno.offers("written offline")
  expect(bruno.view.unmerged[0]?.why).toBe("access")
  expect(
    (await copiesOf(room)).some((n) => n === copyName(room, "bruno")),
  ).toBe(false)

  const again = await bruno.reload()
  await again.offers("written offline")
  await until(() => again.phase === "closed:not_found", "stay out")
  await again.view.unmerged.map(({ id }) => again.session.discard(id))
  await again.offers()
  const third = await again.reload()
  await until(() => third.phase === "closed:not_found", "stay out")
  expect(third.view.unmerged).toEqual([])
  expect(ana.text).toBe("text of the page ")
})

test("whoever becomes read-only with text to send sees the document as it is", async () => {
  const [ana, bruno] = await pair()
  ana.type("shared ")
  await bruno.sees("shared")
  const lose = await offlineThen(bruno, "read")
  bruno.type("kept")
  const { key } = bruno.view
  lose()
  await bruno.offers("kept")
  await until(() => bruno.phase === "readonly:permission", "lock")
  expect(bruno.isEditable).toBe(false)
  expect(bruno.view.save).toBe("saved")
  expect(bruno.view.key).not.toBe(key)
  expect(bruno.view.unmerged[0]?.why).toBe("permission")
  ana.type("more ")
  await bruno.sees("shared more")
  expect(bruno.text).toBe(ana.text)

  room.grant("user:bruno", "write")
  await until(() => bruno.phase === "live", "unlock")
  bruno.type("back")
  await ana.sees("shared more back")
  expect(ana.text).not.toContain("kept")
  expect(bruno.unmerged).toEqual(["kept"])
})

test("text contained in older unmerged text is still another text", async () => {
  const bruno = await open("bruno")
  for (const text of ["keeper", "keep"]) {
    const lose = await offlineThen(bruno, "read")
    bruno.type(text)
    lose()
    await until(() => bruno.phase === "readonly:permission", "lock")
    room.grant("user:bruno", "write")
    await until(() => bruno.phase === "live", "unlock")
  }
  expect(bruno.unmerged).toEqual(["keeper", "keep"])
})

test("a drop in the middle of a restart does not open the doc twice", async () => {
  const [ana, bruno] = await pair()
  ana.type("shared ")
  await bruno.sees("shared")
  const lose = await offlineThen(bruno, "read")
  bruno.type("kept")
  const before = bruno.asked
  lose()
  await bruno.offers("kept")
  await until(() => bruno.opens === 3, "ask for the doc again")
  expect(bruno.wires).toHaveLength(2)
  bruno.wire.cut()
  await until(() => bruno.phase === "readonly:permission", "come back")
  await pass(2_000)
  expect([...room.lines.keys()].filter((w) => w.tab === bruno.id)).toHaveLength(
    1,
  )
  expect(bruno.asked - before).toBeLessThanOrEqual(3)
  expect(bruno.unmerged).toEqual(["kept"])
})

test("a lost notice does not make unmerged text of what the room already has", async () => {
  const bruno = await open("bruno")
  bruno.wire.loses.add("saved")
  bruno.type("saved with no notice")
  await until(() => room.text === "saved with no notice", "save")
  expect(bruno.view.save).toBe("saving")
  room.grant("user:bruno", "read")
  await until(() => bruno.phase === "readonly:permission", "lock")
  await bruno.saves()
  expect(bruno.view.unmerged).toEqual([])
  expect(bruno.text).toBe("saved with no notice")
  expect(room.entries).toBe(2)
})

test("whoever drops in the middle of a restart, without the API, sees that it is opening", async () => {
  const bruno = await open("bruno")
  bruno.type("shared ")
  await bruno.saves()
  const lose = await offlineThen(bruno, "read")
  bruno.type("offline")
  lose()
  await bruno.offers("offline")
  bruno.api = false
  bruno.wire.cut()
  await pass(100)
  expect(["connecting", "offline"]).toContain(bruno.phase)
  expect(bruno.isReady).toBe(false)
  await pass(2_000)
  bruno.api = true
  await until(() => bruno.phase === "readonly:permission", "enter")
  expect(bruno.text).toBe("shared ")
})

test.each<[string, "unauthenticated" | "conflict"]>([
  ["signed out", "unauthenticated"],
  ["switched person", "conflict"],
])(
  "a person who %s finds their text when they come back",
  async (_, access) => {
    const ana = await open("ana")
    ana.type("shared ")
    await ana.saves()
    ana.goOffline()
    ana.type("an idea from Ana")
    room.access.set("user:ana", access)
    ana.goOnline()
    await until(() => ana.phase === `closed:${access}`, "close")
    expect(ana.isEditable).toBe(false)
    expect(ana.edit(typing("NOT"))).toBe(false)
    ana.sneak(typing(" NOT"))
    expect(ana.view.unmerged).toEqual([])
    expect(await copiesOf(room)).toHaveLength(1)
    await pass(200)

    const offline = await ana.reload({ api: false })
    await offline.sees("shared an idea from Ana")
    expect(offline.isEditable).toBe(false)
    room.access.set("user:ana", "write")
    offline.api = true
    await until(() => room.text === "shared an idea from Ana", "send")
    await offline.saves()
  },
)

test.each<EditRefusal>([
  ...([
    "full",
    "day",
    "too_big",
    "shape",
    "gap",
    "conflict",
    "clients",
  ] as const),
])(
  "an edit refused with %s becomes unmerged text, and the doc goes on",
  async (why) => {
    const [ana, bruno] = await pair()
    ana.type("shared ")
    await bruno.sees("shared")
    room.refuse = (update) =>
      new TextDecoder().decode(update).includes("will not fit") ? why : null
    bruno.type("will not fit")
    bruno.type(" nor this")
    await bruno.offers("will not fit nor this")
    expect(bruno.view.unmerged[0]?.why).toBe(why)
    await until(() => bruno.phase === "live", "start over")
    expect(bruno.text).toBe("shared ")
    bruno.type("still fits")
    await ana.sees("shared still fits")
    expect(bruno.unmerged).toEqual(["will not fit nor this"])
  },
)

test("an edit that is too big does not even go out, and becomes unmerged text", async () => {
  const ana = await open("ana")
  await pass(50)
  const from = ana.views.length
  ana.type("z".repeat(MAX_EDIT_BYTES))
  await until(() => ana.view.unmerged.length === 1, "offer")
  const before = ana.views.slice(from).filter((v) => !v.unmerged.length)
  expect(before.map((v) => v.save)).not.toContain("saved")
  expect(ana.view.unmerged[0]?.why).toBe("too_big")
  expect(ana.wires[0]?.messages("edit")).toEqual([])
  await until(() => ana.phase === "live", "start over")
  ana.type("smaller")
  await ana.saves()
  expect(room.text).toBe("smaller")
})

test("what went out right before an edit that is too big stays in the doc, not in the unmerged text", async () => {
  const ana = await open("ana")
  await pass(50)
  ana.type("before ")
  ana.type("z".repeat(MAX_EDIT_BYTES))
  await until(() => ana.view.unmerged.length === 1, "offer")
  expect(ana.unmerged[0]).toMatch(/^z+$/)
  await until(() => ana.phase === "live", "start over")
  expect(ana.text).toBe("before ")
  expect(ana.view.unmerged).toHaveLength(1)
})

test("a clientID that belongs to someone else makes the doc start over", async () => {
  const ana = await open("ana")
  await pass(50)
  room.owners.set(ana.doc.clientID, "user:bruno")
  ana.type("with another's id")
  await ana.offers("with another's id")
  expect(ana.view.unmerged[0]?.why).toBe("conflict")
  await until(() => ana.phase === "live", "start over")
  ana.type("now it works")
  await ana.saves()
  expect(room.text).toBe("now it works")
})

test("a rebuilt document does not mix with the copy of the old one", async () => {
  const ana = await open("ana")
  ana.type("from the old one ")
  await ana.saves()
  ana.goOffline()
  ana.type("offline")
  room.rebuild()
  room.edit(typing("from the new one"))
  ana.goOnline()
  await until(() => ana.phase === "live", "start over")
  expect(ana.text).toBe("from the new one")
  expect(room.text).toBe("from the new one")
  expect(ana.view.unmerged).toMatchObject([{ text: "offline", why: "rebuilt" }])
  const again = await ana.reload({ api: false })
  await again.sees("from the new one")
  expect(again.text).toBe("from the new one")
})

test("a reason that keeps coming back stops the doc, with the text kept", async () => {
  const ana = await open("ana")
  ana.type("shared ")
  await ana.saves()
  room.refuse = () => "shape"
  let mine = 0
  const unsubscribe = ana.handle.subscribe(() => {
    if (ana.isEditable && ana.phase === "live" && mine < 9)
      ana.edit(typing(`attempt ${++mine} `))
  })
  ana.type("attempt 0 ")
  await until(() => ana.phase === "closed:stuck", "stop")
  unsubscribe()
  expect(ana.view.doc).toBeNull()
  // Each refusal asks for the doc twice: to find out what went in, and with the new document.
  expect(ana.opens).toBeLessThanOrEqual(8)
  expect(ana.wires).toHaveLength(1)
  const kept = ana.unmerged.join(" ")
  for (let i = 0; i <= mine; i++) expect(kept).toContain(`attempt ${i}`)
  await pass(3_000)
  expect(ana.opens).toBeLessThanOrEqual(8)
  expect(ana.wires).toHaveLength(1)
})

test("whoever signs in again comes back to the doc, with what they wrote", async () => {
  const ana = await open("ana")
  await pass(50)
  ana.goOffline()
  ana.type("idea")
  await ana.stores()
  room.access.set("user:ana", "unauthenticated")
  ana.goOnline()
  await until(() => ana.phase === "closed:unauthenticated", "stop")
  room.access.set("user:ana", "write")
  await pass(60_000)
  expect(ana.phase).toBe("closed:unauthenticated")
  ana.client.retry()
  await ana.enters()
  await ana.saves()
  expect(room.text).toBe("idea")
  expect(ana.view.unmerged).toEqual([])
})

test("a doc that stopped starting over comes back when tried again", async () => {
  const ana = await open("ana")
  room.refuse = () => "shape"
  const leave = ana.handle.subscribe(() => {
    if (ana.isEditable && ana.phase === "live") ana.edit(typing("x "))
  })
  ana.type("x ")
  await until(() => ana.phase === "closed:stuck", "stop")
  leave()
  room.refuse = null
  ana.client.retry()
  await ana.enters()
  ana.type("now it works")
  await ana.saves()
  expect(room.text).toBe("now it works")
  expect(ana.view.unmerged.length).toBeGreaterThan(0)
})

test("closing and opening again retries a stopped doc", async () => {
  const ana = await open("ana")
  room.access.set("user:ana", "not_found")
  ana.wire.cut()
  await until(() => ana.phase === "closed:not_found", "stop")
  ana.handle.close()
  expect(ana.phase).toBe("connecting")
  await pass(100)
  expect(ana.phase).toBe("connecting")
  room.access.set("user:ana", "write")
  ana.handle.subscribe(() => {})
  await until(() => ana.phase === "live", "come back")
})

test("refusals far apart do not stop the doc", async () => {
  const ana = await open("ana")
  for (let i = 0; i < 5; i++) {
    room.refuse = () => "day"
    ana.type(`${i}`)
    await until(() => ana.view.unmerged.length === i + 1, "offer")
    room.refuse = null
    await until(() => ana.phase === "live", "start over")
    await pass(4_000)
  }
  expect(ana.phase).toBe("live")
})

test("unmerged text comes in reading order, without what was deleted", async () => {
  const [ana, bruno] = await pair()
  ana.type("[from Ana]")
  await bruno.sees("[from Ana]")
  const lose = await offlineThen(bruno, "not_found")
  bruno.type("end deleted")
  bruno.edit(erasing(" deleted".length))
  bruno.edit(adding(() => block("paragraph")))
  bruno.type("another line 🚀")
  bruno.edit(breaking)
  bruno.type("one more")
  bruno.edit((doc) => {
    const first = (bodyOf(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText
    first.insert(0, "start ")
  })
  lose()
  await bruno.offers("start end\nanother line 🚀\none more")
})

test("an empty line and a delete do not become unmerged text", async () => {
  const [ana, bruno, carla] = await Promise.all(
    ["ana", "bruno", "carla"].map(open),
  )
  if (!ana || !bruno || !carla) throw new Error("no tabs")
  ana.type("stay")
  await Promise.all([bruno.sees("stay"), carla.sees("stay")])
  const lose = await offlineThen(bruno, "not_found")
  bruno.edit(adding(() => block("paragraph")))
  const lower = await offlineThen(carla, "read")
  carla.edit(erasing(4))
  lose()
  lower()
  await until(() => bruno.phase === "closed:not_found", "leave")
  expect(bruno.view.unmerged).toEqual([])
  expect(
    (await copiesOf(room)).some((n) => n === copyName(room, "bruno")),
  ).toBe(false)
  await until(() => carla.phase === "readonly:permission", "lock")
  await carla.sees("stay")
  expect(carla.view.unmerged).toEqual([])
})

test("text in a paragraph that someone deleted is offered on the way back", async () => {
  const [ana, bruno, carla] = await Promise.all(
    ["ana", "bruno", "carla"].map(open),
  )
  if (!ana || !bruno || !carla) throw new Error("no tabs")
  ana.type("shared paragraph ")
  await Promise.all([bruno.sees("shared"), carla.sees("shared")])
  await pass(50)
  bruno.goOffline()
  carla.goOffline()
  bruno.type("idea from Brno")
  bruno.edit((doc) => {
    const text = (bodyOf(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText
    text.insert(text.length - 2, "u")
  })
  carla.type("idea")
  carla.edit(breaking)
  carla.type("from Carla")
  room.access.set("user:carla", "read")
  ana.edit(replacing("another title"))
  await ana.saves()
  bruno.goOnline()
  carla.goOnline()
  await bruno.offers("idea from Bruno")
  await carla.offers("idea\nfrom Carla")
  expect(bruno.view.unmerged[0]?.why).toBe("overwritten")
  expect(bruno.opens).toBe(2)
  bruno.type(" and on")
  await Promise.all([ana, carla].map((t) => t.sees("another title and on")))
})
