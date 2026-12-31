import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Sheet } from "../src/doc/sheet.ts"
import {
  breakCopies,
  copiesOf,
  onDisk,
  onlyTheFirst,
  rowsOf,
} from "./broken-disk.ts"
import { FakeRoom } from "./doc-room.ts"
import {
  adding,
  block,
  bodyOf,
  pass,
  setUp,
  Tab,
  type TabOptions,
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

const open = (person: string, options?: TabOptions) =>
  Tab.open(room, person, options)

/** A tab that is offline, with a doc the room has and that is already on disk. */
async function offline() {
  const ana = await open("ana")
  ana.type("shared ")
  await ana.saves()
  await pass(300)
  ana.goOffline()
  return ana
}

/** A copy with text that never left this browser. */
async function leftBehind(text: string) {
  const ana = await offline()
  ana.type(text)
  await ana.stores()
  ana.crash()
  await pass(50)
}

const whys = (tab: Tab) => tab.view.unmerged.map((d) => d.why)

test("offline, it says it is kept only when the row is on disk", async () => {
  const ana = await offline()
  const before = (await rowsOf(room, "ana")).length
  const slow = breakCopies(room, "late", { lateMs: 1_000 })
  ana.type("slowly")
  expect(ana.view.save).toBe("saving")
  await pass(900)
  expect(ana.view.save).toBe("saving")
  await ana.stores()
  slow.stop()
  expect(await rowsOf(room, "ana")).toHaveLength(before + 1)
  expect(ana.view.hasCopy).toBe(true)
})

test("the last row, refused while closing, comes back as unmerged text", async () => {
  const ana = await offline()
  const broken = breakCopies(room, "abort", {
    strikes: onlyTheFirst("readwrite"),
  })
  ana.type("WORDS")
  ana.close()
  await pass(100)
  broken.stop()
  const again = await open("ana")
  await again.offers("WORDS")
  expect(whys(again)).toEqual(["broken_copy"])
  expect(again.text).toBe("shared ")
})

test("a disk that stops with the doc open does not fool the screen", async () => {
  const ana = await offline()
  const dead = breakCopies(room, "silent")
  ana.type("in the tab ")
  await pass(2_900)
  expect(ana.view.save).toBe("saving")
  await pass(200)
  expect(ana.view).toMatchObject({ save: "unsaved", hasCopy: false })
  ana.type("and more")
  expect(ana.view.save).toBe("unsaved")
  ana.close()
  await pass(100)
  dead.stop()
  const again = await open("ana")
  await again.offers("in the tab and more")
  expect(again.text).toBe("shared ")
})

test("closing before the disk times out keeps the text too", async () => {
  const ana = await offline()
  const dead = breakCopies(room, "silent")
  ana.type("in the tab")
  ana.close()
  await pass(3_200)
  dead.stop()
  const again = await open("ana")
  await again.offers("in the tab")
})

test("a person signed out with the disk stopped gets the text as unmerged text", async () => {
  const ana = await offline()
  const dead = breakCopies(room, "silent")
  ana.type("in the tab")
  room.access.set("user:ana", "unauthenticated")
  ana.goOnline()
  await until(() => ana.phase === "closed:unauthenticated", "close")
  await until(() => ana.view.save === "unsaved", "warn")
  dead.stop()
  room.access.set("user:ana", "write")
  ana.client.retry()
  await ana.offers("in the tab")
  await ana.enters()
  expect(ana.text).toBe("shared ")
})

test("a read-only person does not see what the copy brought too late", async () => {
  await leftBehind("OFFLINE")
  room.access.set("user:ana", "read")
  const slow = breakCopies(room, "late", { strikes: onlyTheFirst("readonly") })
  const ana = await open("ana")
  expect(ana.view.hasCopy).toBe(false)
  await ana.offers("OFFLINE")
  expect(whys(ana)).toEqual(["broken_copy"])
  await pass(500)
  expect(ana.text).toBe("shared ")
  room.grant("user:ana", "write")
  await until(() => ana.phase === "live", "unlock")
  await ana.saves()
  expect(ana.text).toBe("shared ")
  expect(room.text).toBe("shared ")
  slow.stop()
  // The unmerged text already has it: the next opening does not send it on its own.
  await ana.session.discard(ana.view.unmerged[0]?.id ?? "")
  const again = await ana.reload()
  await again.enters()
  await again.saves()
  await pass(500)
  expect(room.text).toBe("shared ")
  expect(again.view).toMatchObject({ hasCopy: true, unmerged: [] })
})

test("the late copy of a rebuilt document does not mix with the new one", async () => {
  await leftBehind("OFFLINE")
  room.rebuild()
  room.edit(typing("new"))
  room.access.set("user:ana", "read")
  const slow = breakCopies(room, "late", { strikes: onlyTheFirst("readonly") })
  const ana = await open("ana")
  await ana.offers("OFFLINE")
  await pass(500)
  expect(ana.text).toBe("new")
  slow.stop()
})

test("a late copy that misses nothing stays on disk", async () => {
  const before = await offline()
  before.crash()
  const slow = breakCopies(room, "late", { strikes: onlyTheFirst("readonly") })
  const ana = await open("ana")
  await pass(2_000)
  expect(ana.view).toMatchObject({ hasCopy: false, unmerged: [] })
  slow.stop()
  const again = await ana.reload({ api: false })
  await again.sees("shared ")
})

test("what is written after another new tab ran out of time is not deleted", async () => {
  await leftBehind("OFFLINE ")
  const slow = breakCopies(room, "late", { strikes: onlyTheFirst("readonly") })
  const one = new Tab(room, "ana", { api: false })
  await pass(3_100)
  slow.stop()
  const two = new Tab(room, "ana", { api: false })
  await two.sees("OFFLINE")
  two.type("and on")
  await two.stores()
  await one.offers("OFFLINE")
  await pass(100)
  two.crash()
  one.close()
  const again = await open("ana")
  await until(() => room.text === "shared OFFLINE and on", "send")
  await again.offers()
})

const BAD = new Uint8Array([255, 1, 2, 3])
// A character that says it comes after one that does not exist yet.
const LOOSE = new Uint8Array([1, 1, 5, 0, 132, 5, 7, 1, 120, 0])
const spoiled = [
  ["cannot be read", BAD],
  ["can be read but does not fit the document", LOOSE],
] as const

test.each(spoiled)(
  "a row that %s does not hide the text of the others",
  async (_, bad) => {
    const ana = await offline()
    await onDisk(room, "ana", (rows) => rows.add(bad))
    ana.type("OFFLINE")
    await ana.stores()
    ana.crash()
    const again = new Tab(room, "ana", { api: false })
    await again.sees("shared OFFLINE")
    expect(again.view).toMatchObject({ save: "local", hasCopy: true })
    again.api = true
    await again.saves()
    expect(room.text).toBe("shared OFFLINE")
    await pass(300)
    expect(await rowsOf(room, "ana")).not.toContainEqual(bad)
  },
)

test("what depended on the damaged row is offered, only once", async () => {
  const ana = await offline()
  ana.type("first ")
  await ana.stores()
  ana.type("later")
  await ana.stores()
  ana.crash()
  const keys = await onDisk(room, "ana", (rows) => rows.getAllKeys())
  const broken = keys.at(-2)
  await onDisk(room, "ana", (rows) => rows.put(BAD, broken))
  const again = await open("ana")
  await again.offers("later")
  expect(whys(again)).toEqual(["broken_copy"])
  again.type("more")
  await again.saves()
  expect(room.text).toBe("shared more")
  await again.session.discard(again.view.unmerged[0]?.id ?? "")
  const third = await again.reload()
  await third.enters()
  await pass(300)
  expect(third.view).toMatchObject({ hasCopy: true, unmerged: [] })
})

test.each(spoiled)(
  "a row that %s does not hold back whoever loses the doc",
  async (_, bad) => {
    const ana = await offline()
    ana.type("kept")
    await ana.stores()
    await onDisk(room, "ana", (rows) => rows.add(bad))
    room.access.set("user:ana", "not_found")
    ana.goOnline()
    await until(() => ana.phase === "closed:not_found", "leave")
    expect(ana.unmerged).toEqual(["kept"])
  },
)

const known = { level: "write", editor: 1, confirmed: BAD, mine: [] }

test("whoever loses the doc with a damaged copy still gets what they wrote", async () => {
  const ana = await offline()
  ana.type("kept")
  await ana.stores()
  await onDisk(room, "ana", (_, facts) => facts.put(known, "known"))
  room.access.set("user:ana", "not_found")
  ana.goOnline()
  await until(() => ana.phase === "closed:not_found", "leave")
  expect(ana.unmerged).toEqual(["kept"])
})

test("a copy that makes no sense keeps nobody out", async () => {
  await leftBehind("OFFLINE")
  await onDisk(room, "ana", (_, facts) => facts.put(known, "known"))
  vi.spyOn(console, "error").mockImplementation(() => {})
  const ana = await open("ana")
  expect(ana.text).toBe("shared ")
  expect(ana.view.hasCopy).toBe(false)
  ana.type("more")
  await ana.saves()
  expect(room.text).toBe("shared more")
  // The one that did not open let go of the disk: deleted from outside, it does not come back.
  for (const name of await copiesOf(room)) indexedDB.deleteDatabase(name)
  await pass(100)
  expect(await copiesOf(room)).toEqual([])
})

test("an opening that fails says it stopped, and can be tried again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const failing = vi.spyOn(Sheet, "open").mockRejectedValue(new Error("x"))
  const ana = new Tab(room, "ana")
  await until(() => ana.phase === "closed:stuck", "stop")
  failing.mockRestore()
  ana.client.retry()
  await ana.enters()
  ana.type("now it works")
  await ana.saves()
})

test("two slow databases delay the doc only once", async () => {
  const before = await offline()
  before.crash()
  const { open: real } = IDBFactory.prototype
  const slow = vi.spyOn(IDBFactory.prototype, "open")
  slow.mockImplementation(function (this: IDBFactory, ...args) {
    const late = {} as IDBOpenDBRequest
    setTimeout(() => {
      const asked = real.apply(this, args)
      asked.onsuccess = () =>
        late.onsuccess?.call(late, { target: asked } as unknown as Event)
    }, 2_900)
    return late
  })
  const began = Date.now()
  const again = new Tab(room, "ana", { api: false })
  await again.sees("shared")
  expect(Date.now() - began).toBeLessThan(3_500)
  expect(again.view.hasCopy).toBe(true)
})

test.each([
  ["throws when created", { throws: true }],
  ["does not exist", { throws: false }],
])(
  "the doc opens in a browser where the channel between tabs %s",
  async (_, how) => {
    class Insecure {
      constructor() {
        throw new DOMException("The operation is insecure.", "SecurityError")
      }
    }
    vi.stubGlobal("BroadcastChannel", how.throws ? Insecure : undefined)
    room.refuse = () => "shape"
    const ana = await open("ana")
    ana.type("unmerged")
    await ana.offers("unmerged")
    room.refuse = null
    await until(() => ana.phase === "live", "start over")
    ana.type("more")
    await ana.saves()
    const again = await ana.reload()
    await again.offers("unmerged")
    await again.session.discard(again.view.unmerged[0]?.id ?? "")
    await again.offers()
  },
)

test("deleting offline counts as something to send, also after a reload", async () => {
  room.edit(typing("my words"))
  const ana = await open("ana")
  await ana.sees("my words")
  await pass(300)
  ana.goOffline()
  await until(() => ana.phase === "offline", "drop")
  expect(ana.view.save).toBe("saved")
  ana.edit((doc) => {
    const { firstChild } = bodyOf(doc)
    const text = (firstChild as unknown as { get(i: number): unknown }).get(0)
    ;(text as { delete(at: number, count: number): void }).delete(3, 5)
  })
  await ana.stores()
  const again = await ana.reload({ api: false })
  await until(() => again.isReady, "open from the copy")
  expect(again.text).toBe("my ")
  expect(again.view.save).toBe("local")
  again.api = true
  again.goOnline()
  await until(() => room.text === "my ", "send")
  await again.saves()
  await pass(300)
  const third = await again.reload({ api: false })
  await until(() => third.isReady, "open from the copy")
  expect(third.view.save).toBe("saved")
})

test("the other tab, with everything saved, does not forget what this one deleted", async () => {
  const one = await open("ana")
  one.type("some text")
  await one.saves()
  const two = await open("ana")
  await two.sees("some text")
  await pass(300)
  two.goOffline()
  two.edit((doc) => {
    const line = bodyOf(doc).get(0)
    ;(line as { delete(at: number, count: number): void }).delete(0, 1)
  })
  await two.stores()
  one.edit(adding(() => block("paragraph", "another line")))
  await one.saves()
  await pass(300)
  two.crash()
  one.close()
  await pass(50)
  const again = new Tab(room, "ana", { api: false })
  await until(() => again.isReady, "open from the copy")
  expect(again.view.save).toBe("local")
})

test("closing waits for the row still on its way to disk", async () => {
  const ana = await offline()
  const slow = breakCopies(room, "late", { lateMs: 500 })
  ana.type("on the way")
  ana.close()
  await pass(2_500)
  slow.stop()
  const again = new Tab(room, "ana", { api: false })
  await again.sees("shared on the way")
  expect(again.view.unmerged).toEqual([])
})
