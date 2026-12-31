import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { bytesOf, copiesOf, copyName, rowsOf } from "./broken-disk.ts"
import { FakeRoom } from "./doc-room.ts"
import {
  adding,
  block,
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

/** The browser refuses the first save when the second is already queued. */
function refuseTheNextWrite() {
  const { add } = IDBObjectStore.prototype
  let writes = 0
  const spy = vi.spyOn(IDBObjectStore.prototype, "add")
  spy.mockImplementation(function (this: IDBObjectStore, ...args) {
    const request = add.apply(this, args)
    if (++writes === 1) this.transaction.abort()
    return request
  })
  return () => spy.mockRestore()
}

const isLocked = (tab: Tab) => tab.isReady && !tab.isEditable

test("the doc opens from the copy without the API, and sends later", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  bruno.type("before ")
  await bruno.saves()
  const again = await bruno.reload({ api: false })
  await until(() => again.isEditable, "open from the copy")
  expect(again.text).toBe("before ")
  again.type("no api")
  await again.stores()
  await pass(300)
  expect(ana.text).toBe("before ")
  again.api = true
  await ana.sees("before no api")
  await again.saves()
})

test("what was written offline survives closing the tab", async () => {
  const ana = await open("ana")
  await pass(50)
  ana.goOffline()
  ana.type("offline")
  await pass(20)
  ana.crash()
  const again = new Tab(room, "ana")
  await until(() => room.text === "offline", "send")
  await again.saves()
  expect(again.view.unmerged).toEqual([])
})

test("the copy of a read-only person opens locked", async () => {
  room.access.set("user:ana", "read")
  const ana = await open("ana")
  room.edit((doc) => replacing("to read")(doc))
  await ana.sees("to read")
  const again = await ana.reload({ api: false })
  await again.sees("to read")
  expect(isLocked(again)).toBe(true)
})

test("two tabs share the copy: the text of the one that does not connect is saved", async () => {
  const one = await open("bruno")
  one.type("shared ")
  await one.saves()
  await pass(300)
  const two = new Tab(room, "bruno", { api: false })
  await until(() => two.isEditable, "open from the copy")
  two.type("only in the second tab")
  await pass(100)
  room.grant("user:bruno", "not_found")
  await one.offers("only in the second tab")
  two.api = true
  await until(() => two.phase === "closed:not_found", "leave")
  expect(two.unmerged).toEqual(["only in the second tab"])
  expect(await copiesOf(room)).toEqual([])
})

test("two tabs with text to send offer both, once each", async () => {
  const [ana, one] = await Promise.all([open("ana"), open("bruno")])
  ana.type("shared ")
  await one.sees("shared")
  const two = await open("bruno")
  await two.sees("shared")
  await pass(300)
  one.goOffline()
  two.goOffline()
  one.type("from the first ")
  two.type("from the second ")
  await pass(100)
  room.access.set("user:bruno", "read")
  one.goOnline()
  two.goOnline()
  for (const tab of [one, two]) {
    await until(() => tab.phase === "readonly:permission", "lock")
    await tab.sees("shared")
    expect(tab.text).toBe(ana.text)
  }
  await pass(1_000)
  const check = async (tab: Tab) => {
    await until(() => tab.view.unmerged.length > 0, "offer")
    const all = tab.unmerged.join("\n")
    expect(all.split("from the first")).toHaveLength(2)
    expect(all.split("from the second")).toHaveLength(2)
  }
  await check(one)
  await check(two)
  await check(await one.reload())
})

test("the copy that the other tab rebuilds does not go back to whoever started over", async () => {
  const one = await open("bruno")
  const two = await open("bruno")
  one.type("shared ")
  await two.sees("shared")
  await pass(300)
  one.goOffline()
  two.goOffline()
  one.type("from the first ")
  two.type("from the second ")
  await pass(100)
  room.access.set("user:bruno", "read")
  one.goOnline()
  await until(() => one.phase === "readonly:permission", "lock")
  await pass(1_000)
  expect(one.phase).toBe("readonly:permission")
  expect(one.text).toBe("shared ")
  expect(one.wires).toHaveLength(2)
  expect(one.opens).toBe(3)
})

test("what is written after another tab deletes the copy is not lost", async () => {
  const one = await open("bruno")
  one.type("shared ")
  await one.saves()
  const two = await open("bruno")
  await two.sees("shared")
  await pass(300)
  two.api = false
  room.grant("user:bruno", "not_found")
  await until(() => one.phase === "closed:not_found", "leave")
  await pass(100)
  two.type("IDEA")
  await pass(100)
  two.crash()
  const again = new Tab(room, "bruno")
  await until(() => again.phase === "closed:not_found", "leave")
  expect(again.unmerged).toEqual(["IDEA"])
})

test("a copy that was not read in time is not deleted", async () => {
  const bruno = await open("bruno")
  await pass(300)
  bruno.goOffline()
  bruno.type("written offline yesterday")
  await pass(100)
  bruno.crash()
  room.access.set("user:bruno", "not_found")
  const { open: real } = IDBFactory.prototype
  const slow = vi.spyOn(IDBFactory.prototype, "open")
  slow.mockImplementation(function (this: IDBFactory, name, version) {
    const late = {} as IDBOpenDBRequest
    if (name !== copyName(room, "bruno")) return real.call(this, name, version)
    setTimeout(() => {
      const asked = real.call(this, name, version)
      asked.onsuccess = () =>
        late.onsuccess?.call(late, { target: asked } as unknown as Event)
    }, 4_000)
    return late
  })
  const first = new Tab(room, "bruno")
  await until(() => first.phase === "closed:not_found", "leave")
  expect(first.view.unmerged).toEqual([])
  await pass(2_000)
  first.close()
  slow.mockRestore()
  const second = new Tab(room, "bruno")
  await until(() => second.phase === "closed:not_found", "leave")
  expect(second.unmerged).toEqual(["written offline yesterday"])
})

test("a refused save turns the copy off, and nothing is lost on the way back", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  bruno.type("shared ")
  await bruno.saves()
  await pass(300)
  const restore = refuseTheNextWrite()
  bruno.type("first ")
  bruno.type("later")
  await ana.sees("shared first later")
  await until(() => !bruno.view.hasCopy, "warn")
  restore()
  const again = await bruno.reload()
  await again.enters()
  expect(again.text).toBe("shared first later")
  expect(again.view.hasCopy).toBe(true)
  await pass(100)
  expect(again.view.unmerged).toEqual([])
})

/** Writes twice, and only the second reaches the disk. */
async function leaveAHole(tab: Tab) {
  const { store } = tab.sheet.copy as unknown as {
    store: (update: Uint8Array, origin: unknown) => void
  }
  tab.doc.off("update", store)
  tab.type("first ")
  tab.doc.on("update", store)
  tab.type("later")
  await pass(100)
}

test("with a gap in the copy, the rest is offered until the room says it has it", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  bruno.type("shared ")
  await bruno.saves()
  await pass(300)
  await leaveAHole(bruno)
  await ana.sees("shared first later")
  bruno.crash()
  const again = new Tab(room, "bruno", { api: false })
  await again.offers("later")
  expect(again.view.unmerged[0]?.why).toBe("broken_copy")
  await again.sees("shared")
  expect(again.text).toBe("shared ")
  again.api = true
  await again.sees("shared first later")
  await again.offers()
  const third = await again.reload({ api: false })
  await third.sees("shared first later")
  expect(third.view.unmerged).toEqual([])
})

test("with a gap in the copy, the doc still takes edits", async () => {
  const ana = await open("ana")
  ana.type("shared ")
  await ana.saves()
  await pass(300)
  ana.goOffline()
  await leaveAHole(ana)
  ana.crash()
  const again = await open("ana")
  await again.offers("later")
  again.type("more")
  await again.saves()
  expect(room.text).toBe("shared more")
  expect(again.wires).toHaveLength(1)
})

test("a gap in the copy of a lost doc still yields what is left", async () => {
  const one = await open("bruno")
  one.type("shared ")
  await one.saves()
  const two = await open("bruno")
  await two.sees("shared")
  await pass(300)
  one.goOffline()
  two.goOffline()
  await leaveAHole(two)
  two.crash()
  room.access.set("user:bruno", "not_found")
  one.goOnline()
  await until(() => one.phase === "closed:not_found", "leave")
  expect(one.unmerged).toEqual(["later"])
})

test("the text of a closed tab, in a replaced block, is still offered", async () => {
  const [ana, one] = await Promise.all([open("ana"), open("bruno")])
  ana.type("shared paragraph ")
  const two = await open("bruno")
  await Promise.all([one, two].map((t) => t.sees("shared")))
  await pass(300)
  one.goOffline()
  two.goOffline()
  two.type("an hour of Bruno's deleted")
  two.edit(erasing(" deleted".length))
  await pass(50)
  two.crash()
  ana.edit(replacing("another title"))
  await ana.saves()
  one.goOnline()
  await one.sees("another title")
  await pass(300)
  const again = await open("bruno")
  await again.offers("an hour of Bruno's")
  expect(again.view.unmerged[0]?.why).toBe("overwritten")
  await again.session.discard(again.view.unmerged[0]?.id ?? "")
  await again.offers()
  const third = await again.reload()
  await third.enters()
  await third.saves()
  await pass(300)
  expect(third.view.unmerged).toEqual([])
})

test("a discard in one tab does not touch the text of the other", async () => {
  const one = await open("bruno")
  const two = await open("bruno")
  await pass(300)
  one.goOffline()
  one.type("will not merge")
  room.grant("user:bruno", "read")
  one.goOnline()
  await one.offers("will not merge")
  await two.offers("will not merge")
  room.grant("user:bruno", "write")
  await until(() => one.phase === "live" && two.phase === "live", "come back")
  two.goOffline()
  two.type("from the other tab")
  await one.session.discard(one.view.unmerged[0]?.id ?? "")
  await two.offers()
  two.goOnline()
  await one.sees("from the other tab")
  await two.saves()
})

test("writing in a copy that the other tab already started over keeps everything again", async () => {
  const one = await open("ana")
  one.type("shared ")
  await one.saves()
  const two = await open("ana")
  await two.sees("shared")
  await pass(300)
  two.goOffline()
  two.type("before ")
  await two.stores()
  room.refuse = () => "shape"
  one.type("refused")
  await until(() => one.unmerged.length > 0, "offer")
  room.refuse = null
  await until(() => one.phase === "live", "start over")
  await pass(300)
  two.type("after")
  await two.stores()
  two.crash()
  one.close()
  await pass(50)
  const again = new Tab(room, "ana", { api: false })
  await again.sees("shared before after")
})

test("a copy deleted from outside comes back whole", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  bruno.type("before ")
  await bruno.saves()
  await pass(300)
  indexedDB.deleteDatabase(copyName(room, "bruno"))
  await pass(50)
  bruno.type("after ")
  await ana.sees("before after")
  await pass(300)
  expect(bruno.view.hasCopy).toBe(true)
  const again = await bruno.reload({ api: false })
  await again.sees("before after ")
})

test("the copy merges while the doc is open, and loses nothing", async () => {
  const ana = await open("ana")
  const letters = Array.from({ length: 1_100 }, (_, i) => String(i % 10))
  for (const letter of letters) {
    ana.type(letter)
    if (Number(letter) === 9) await pass(20)
  }
  await ana.saves()
  await pass(300)
  expect((await rowsOf(room, "ana")).length).toBeLessThan(500)
  const again = await ana.reload({ api: false })
  await again.sees(letters.join(""))
})

/** Writes and deletes 25,000 characters in 500 edits, and waits for the room to have it all. */
async function scribble(tab: Tab) {
  for (const edit of [typing("a".repeat(100)), erasing(100)])
    for (let i = 0; i < 250; i++) {
      tab.edit(edit)
      if (i % 5 === 4) await pass(10)
    }
  await tab.saves()
  await pass(300)
}

test("the copy does not grow with what was deleted", async () => {
  const ana = await open("ana")
  for (let i = 0; i < 3; i++) await scribble(ana)
  expect(await bytesOf(room, "ana")).toBeLessThan(40_000)
  ana.type("stay")
  await ana.saves()
  const again = await ana.reload()
  await again.enters()
  await pass(300)
  expect(await rowsOf(room, "ana")).toHaveLength(1)
  expect(await bytesOf(room, "ana")).toBeLessThan(300)
  const third = await again.reload({ api: false })
  await third.sees("stay")
})

test("as it shrinks, the copy keeps what only the other tab wrote", async () => {
  const one = await open("ana")
  one.type("shared ")
  await one.saves()
  const two = await open("ana")
  await two.sees("shared")
  await pass(300)
  two.goOffline()
  two.type("from the second")
  await two.stores()
  await scribble(one)
  two.crash()
  one.close()
  await pass(50)
  expect(room.text).toBe("shared ")
  const again = await open("ana")
  await again.saves()
  expect(room.text).toBe("shared from the second")
})

test("offline, the copy merges without losing what someone overwrote", async () => {
  const [ana, bruno] = await Promise.all([open("ana"), open("bruno")])
  ana.type("shared ")
  await bruno.sees("shared")
  await pass(300)
  ana.goOffline()
  for (let i = 0; i < 600; i++) {
    ana.type(i < 595 ? "." : "end")
    if (i % 10 === 9) await pass(5)
  }
  await ana.stores()
  expect((await rowsOf(room, "ana")).length).toBeLessThan(500)
  ana.crash()
  bruno.edit(replacing("another title"))
  await bruno.saves()
  const again = await open("ana")
  await until(() => again.view.unmerged.length === 1, "offer")
  expect(again.view.unmerged[0]?.text).toContain("..endend")
})

test.each<[string, () => IDBOpenDBRequest]>([
  [
    "that fails",
    () => {
      throw new Error("no database")
    },
  ],
  ["that does not answer", () => ({}) as IDBOpenDBRequest],
])(
  "with a database %s, the doc opens with no copy and says so",
  async (_, broken) => {
    const ana = await open("ana")
    vi.spyOn(IDBFactory.prototype, "open").mockImplementation(broken)
    const bruno = await open("bruno")
    expect(bruno.view.hasCopy).toBe(false)
    bruno.type("one ")
    await ana.sees("one")
    bruno.goOffline()
    bruno.type("two ")
    expect(bruno.view.save).toBe("unsaved")
    room.access.set("user:bruno", "read")
    bruno.goOnline()
    await bruno.offers("two")
    await until(() => bruno.phase === "readonly:permission", "start over")
    expect(bruno.text).toBe("one ")
  },
)

test("a database that does not answer delays the doc only once", async () => {
  const ana = await open("ana")
  ana.type("one ")
  await ana.saves()
  await pass(300)
  ana.close()
  await pass(100)
  const silent = () => ({}) as IDBOpenDBRequest
  const opening = vi.spyOn(IDBFactory.prototype, "open")
  opening.mockImplementation(silent)
  const began = Date.now()
  const again = await open("ana")
  await again.sees("one ")
  expect(Date.now() - began).toBeLessThan(4_000)
  expect(again.view.hasCopy).toBe(false)
  // The copy that was already there is still on disk.
  opening.mockRestore()
  const later = await again.reload({ api: false })
  await later.sees("one ")
})

test("closing the doc offline and with no copy keeps it as unmerged text", async () => {
  const ana = await open("ana")
  await pass(300)
  const restore = refuseTheNextWrite()
  ana.type("one ")
  await until(() => !ana.view.hasCopy, "lose the copy")
  restore()
  await ana.saves()
  ana.goOffline()
  ana.type("two")
  expect(ana.view.save).toBe("unsaved")
  ana.close()
  await pass(100)
  const again = await open("ana")
  await again.offers("two")
  expect(again.text).toBe("one ")
})

test("when the page hides, what waits for its time goes at once", async () => {
  const listeners = new Map<string, () => void>()
  vi.stubGlobal("addEventListener", (type: string, work: () => void) =>
    listeners.set(type, work),
  )
  vi.stubGlobal("removeEventListener", () => {})
  const ana = await open("ana")
  await pass(50)
  ana.type("a")
  ana.type("b")
  expect(ana.wire.messages("edit")).toEqual([])
  listeners.get("pagehide")?.()
  expect(ana.wire.messages("edit")).toHaveLength(1)
  await until(() => room.text === "ab", "arrive")
})

test("two people in the same browser each have their own copy", async () => {
  const ana = await open("ana")
  ana.type("shared ")
  await ana.saves()
  ana.goOffline()
  ana.type("only from Ana")
  await pass(100)
  ana.close()
  const bruno = await open("bruno")
  await bruno.sees("shared")
  expect(bruno.text).toBe("shared ")
  expect(bruno.view.unmerged).toEqual([])
  expect(await copiesOf(room)).toHaveLength(2)
})

test("the last text before the tab closes reaches the room", async () => {
  const ana = await open("ana")
  await pass(50)
  ana.type("a")
  ana.edit(adding(() => block("paragraph", "last line")))
  ana.close()
  await until(() => room.text === "a\nlast line", "arrive")
})
