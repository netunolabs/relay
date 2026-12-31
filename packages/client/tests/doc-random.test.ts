import {
  afterEach,
  beforeEach,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"
import * as Y from "yjs"
import { Restarts } from "../src/doc/restarts.ts"
import {
  breakBoth,
  breakCopies,
  breakUnmerged,
  type Fault,
} from "./broken-disk.ts"
import { FakeRoom, FIELD, textOf } from "./doc-room.ts"
import {
  block,
  bodyOf,
  pass,
  setUp,
  Tab,
  type TabOptions,
  tearDown,
  until,
} from "./doc-tab.ts"

const { reseed, draw, chance, pick } = await vi.hoisted(
  () => import("./seeded.ts"),
)

const tokensIn = (text: string): string[] => text.match(/\[\d+\]/g) ?? []

const FIELDS = [FIELD, "title"]

/** The text of every field, to look for what was written in any of them. */
const allOf = (doc: Y.Doc | null): string =>
  doc ? FIELDS.map((field) => textOf(doc, field)).join("\n") : ""

/** What this row of the history keeps, also what the row itself already deletes. */
const writtenIn = (update: Uint8Array): string[] =>
  Y.decodeUpdate(update).structs.flatMap((struct) =>
    struct instanceof Y.Item && struct.content instanceof Y.ContentString
      ? tokensIn(struct.content.str)
      : [],
  )

const runsOf = (doc: Y.Doc, field: string): Y.XmlText[] =>
  bodyOf(doc, field)
    .toArray()
    .flatMap((b) => (b as Y.XmlElement).toArray())
    .filter((kid) => kid instanceof Y.XmlText)

const isLive = (tab: Tab) => tab.phase === "live" && tab.view.save === "saved"
// With the disk stopped, unmerged text has nowhere to go, and the screen keeps warning.
const isSent = ({ phase, view, leftovers }: Tab) =>
  phase === "live" && !view.provider?.pending && leftovers.loose.length > 0
// Many reasons in a row stop a tab, and opening it again is up to the person.
const isSettled = (tab: Tab) =>
  isLive(tab) || isSent(tab) || tab.phase === "closed:stuck"

/** Everything people wrote, and where it ended up. */
class Story {
  readonly room = new FakeRoom("wiki:acme:1")
  readonly slots: Tab[]
  readonly typed: { token: string; person: string; field: string }[] = []
  /** The room already saved it. */
  readonly seen = new Set<string>()
  /** Whoever wrote it deleted it. */
  readonly erased = new Set<string>()
  /** The screen said this browser kept it. */
  readonly stored = new Set<string>()
  /** It was only in a tab that died before anyone kept it. */
  readonly unsafe = new Set<string>()
  /** The chance that the room loses its memory, at each step. */
  private readonly falls: number

  constructor(falls: number) {
    this.falls = falls
    const { room } = this
    this.slots = ["ana", "ana", "bruno"].map((name) => this.open(name))
    room.onChange = () => {
      const { update } = room.log.at(-1) ?? {}
      for (const token of update ? writtenIn(update) : []) this.seen.add(token)
    }
  }

  async step() {
    const i = Math.floor(draw() * this.slots.length)
    const tab = this.slots[i]
    if (!tab) return
    const dice = draw()
    if (dice < 0.5) this.write(tab)
    else if (dice < 0.6) this.erase(tab)
    else if (dice < 0.72) tab.goOffline()
    else if (dice < 0.84) tab.goOnline()
    else if (dice < 0.89) this.slots[i] = await this.replace(tab)
    else if (dice < 0.92) this.refuseOne()
    else if (dice < 0.98) this.change(tab)
    else if (dice < 0.985) this.room.rebuild()
    const { access } = this.room
    if (access.get(tab.person) === "read" && chance(0.4))
      this.room.grant(tab.person, "write")
    if (chance(0.6)) await pass(Math.floor(draw() * 60))
    if (chance(0.1)) await pass(1_000)
    if (chance(0.1)) this.room.snapshot()
    if (chance(this.falls)) this.room[pick(["crash", "doze"] as const)]()
  }

  private write(tab: Tab) {
    const token = `[${this.typed.length}]`
    const field = pick(FIELDS)
    const wrote = tab.edit((doc) => {
      const runs = runsOf(doc, field)
      const run = chance(0.75) && runs.length ? pick(runs) : null
      if (!run) {
        const at = Math.floor(draw() * (bodyOf(doc, field).length + 1))
        return bodyOf(doc, field).insert(at, [block("paragraph", token)])
      }
      const ends = [...run.toString().matchAll(/\]/g)].map((m) => m.index + 1)
      run.insert(pick([0, ...ends]), token)
    }, field)
    if (wrote) this.typed.push({ token, person: tab.person, field })
  }

  private erase(tab: Tab) {
    const field = pick(FIELDS)
    tab.edit((doc) => {
      const body = bodyOf(doc, field)
      const at = Math.floor(draw() * body.length)
      const gone = body.get(at)
      if (!(gone instanceof Y.XmlElement)) return
      for (const token of tokensIn(gone.toString())) this.erased.add(token)
      body.delete(at, 1)
    }, field)
  }

  private async replace(tab: Tab): Promise<Tab> {
    if (chance(0.5) && tab.view.doc) this.crash(tab)
    else tab.close()
    if (chance(0.5)) await pass(100)
    const name = tab.person.replace("user:", "")
    return this.open(name, { online: chance(0.7) })
  }

  private open(name: string, options: TabOptions = {}): Tab {
    const tab = new Tab(this.room, name, { fields: FIELDS, ...options })
    tab.handle.subscribe(() => {
      if (tab.view.save !== "local") return
      for (const token of tokensIn(allOf(tab.view.doc))) this.stored.add(token)
    })
    return tab
  }

  private crash(tab: Tab) {
    const { copy } = tab.sheet
    const { loose } = tab.leftovers
    const { save } = tab.view
    if (!copy.works || copy.busy)
      for (const token of tokensIn(allOf(tab.view.doc)))
        if (!this.stored.has(token)) this.unsafe.add(token)
    // Unmerged text that is not on disk dies with the tab, and the screen cannot have said
    // otherwise.
    if (!copy.shelters(loose)) {
      expect(["saving", "unsaved"]).toContain(save)
      for (const token of loose.flatMap((d) => tokensIn(d.text)))
        if (!copy.works || !this.stored.has(token)) this.unsafe.add(token)
    }
    tab.crash()
  }

  private refuseOne() {
    this.room.refuse = () => {
      this.room.refuse = null
      return "shape"
    }
  }

  private change(tab: Tab) {
    this.room.grant(tab.person, "read")
  }

  /** The disk works again, and the tabs are reloaded. */
  async reload(disk: ReturnType<typeof breakCopies>) {
    // A tab that was closing still waits for a save to time out.
    await pass(4_000)
    disk.stop()
    // And it insists on the unmerged text that did not fit.
    await pass(9_000)
    for (const [i, tab] of this.slots.entries())
      this.slots[i] = await tab.reload({ online: true })
  }

  async settle() {
    this.room.refuse = null
    const { access } = this.room
    for (const tab of this.slots) {
      if (access.get(tab.person) === "read")
        this.room.grant(tab.person, "write")
      tab.goOnline()
    }
    // A kicked person still seems to be in the room for a moment.
    await pass(50)
    // The room waits up to 60 s for characters it lost.
    await until(() => this.slots.every(isSettled), "everyone saves", 90_000)
    for (const [i, tab] of this.slots.entries())
      if (tab.phase !== "live")
        this.slots[i] = await tab.reload({ online: true })
    await until(() => this.slots.every(isSettled), "everyone comes back")
    this.room.snapshot()
    // The screen waits 2 s with no changes before it says saved.
    await pass(2_500)
  }

  /** What nobody finds any more, neither in the doc nor in unmerged text. */
  lost = (): string[] => {
    const { seen, erased, unsafe, slots } = this
    return this.typed
      .filter(({ token, person }) => {
        if ([seen, erased, unsafe].some((known) => known.has(token)))
          return false
        const own = slots.filter((tab) => tab.person === person)
        return !own.some((tab) => tab.unmerged.join().includes(token))
      })
      .map(({ token }) => token)
  }
}

function check({ room, slots, typed, lost }: Story) {
  for (const tab of slots) {
    expect(isLive(tab)).toBe(true)
    expect(tab.echoes).toBe(0)
    expect(allOf(tab.view.doc)).toBe(allOf(room.doc))
  }
  const alive = tokensIn(allOf(room.doc))
  expect(new Set(alive).size).toBe(alive.length)
  expect(typed.length).toBeGreaterThan(5)
  expect(lost()).toEqual([])
  const isAlive = (text: string) =>
    tokensIn(text).every((token) => alive.includes(token))
  expect(slots.flatMap((tab) => tab.unmerged).filter(isAlive)).toEqual([])
  // Nothing changes field: not in the room, nor in unmerged text that knows where it came from.
  const homes = new Map(typed.map(({ token, field }) => [token, field]))
  const kept = slots.flatMap((tab) => tab.view.unmerged)
  const places = [
    ...FIELDS.map((field) => ({ field, text: room.textIn(field) })),
    ...kept.flatMap(({ field, text }) => (field ? [{ field, text }] : [])),
  ]
  for (const { field, text } of places)
    for (const token of tokensIn(text)) expect(homes.get(token)).toBe(field)
}

let compared: MockInstance<Restarts["heals"]>

/** They compared, and nobody started over because of it. */
function checkSums() {
  expect(compared).toHaveBeenCalled()
  expect(compared.mock.calls.filter(([isSame]) => !isSame)).toEqual([])
}

function begin(seed: number, falls = 0): Story {
  reseed(seed)
  compared = vi.spyOn(Restarts.prototype, "heals")
  vi.spyOn(Math, "random").mockImplementation(draw)
  return new Story(falls)
}

beforeEach(setUp)
afterEach(tearDown)

// `SEED=1000` tells another 40 stories.
const first = Number(process.env.SEED ?? 1)
const seeds = Array.from({ length: 40 }, (_, i) => first + i)

test.each(seeds)(
  "nothing that is written is lost (random pick %i)",
  async (seed) => {
    const story = begin(seed)
    await pass(100)
    for (let i = 0; i < 120; i++) await story.step()
    await story.settle()
    check(story)
    checkSums()
  },
  20_000,
)

test.each(seeds)(
  "nothing is lost even when the room loses its memory (random pick %i)",
  async (seed) => {
    const story = begin(seed, 0.06)
    await pass(100)
    for (let i = 0; i < 120; i++) await story.step()
    await story.settle()
    check(story)
    // Nothing the room lost was kept in the browser.
    for (const [i, tab] of story.slots.entries())
      story.slots[i] = await tab.reload()
    await story.settle()
    check(story)
  },
  20_000,
)

const faults: Fault[] = ["abort", "silent", "late"]
const disks = {
  copies: (room: FakeRoom, fault: Fault) =>
    breakCopies(room, fault, { strikes: () => chance(0.03) }),
  "unmerged text": (_: FakeRoom, fault: Fault) =>
    breakUnmerged(fault, { strikes: () => chance(0.3) }),
  everything: (_: FakeRoom, fault: Fault) =>
    breakBoth(fault, { strikes: () => chance(0.05) }),
}
const broken = seeds
  .slice(0, 8)
  .flatMap((seed) =>
    faults.flatMap((fault) =>
      (Object.keys(disks) as (keyof typeof disks)[]).map(
        (which) => [which, fault, seed] as const,
      ),
    ),
  )

test.each(broken)(
  "nothing is lost when the disk fails for %s (%s, random pick %i)",
  async (which, fault, seed) => {
    const story = begin(seed)
    const disk = disks[which](story.room, fault)
    await pass(100)
    for (let i = 0; i < 120; i++) {
      await story.step()
      if (chance(0.05)) disk.restart()
    }
    await story.settle()
    await story.reload(disk)
    await story.settle()
    check(story)
    checkSums()
  },
  20_000,
)
