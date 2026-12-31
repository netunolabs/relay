import { evictDurableObject } from "cloudflare:test"
import { sumOf } from "@netunolabs/relay-contract"
import { afterEach, describe, expect, test, vi } from "vitest"
import { changeOf, Unfit } from "../src/doc/change.ts"
import type { Clients } from "../src/doc/clients.ts"
import { Judge } from "../src/doc/judge.ts"
import { LIMITS } from "../src/doc/limits.ts"
import { Page } from "../src/doc/page.ts"
import type { Telemetry } from "../src/telemetry.ts"
import {
  block,
  type Erased,
  forged,
  lines,
  mark,
  type Piece,
  text,
} from "./doc-forge.ts"
import {
  callEdit,
  cool,
  DocPeer,
  docOf,
  editCall,
  FIELD,
  limits,
  rebuilt,
  rootsOf,
  snapshotIn,
  Y,
} from "./doc-peer.ts"
import {
  aliveIn,
  blockEdit,
  Dice,
  honestEdit,
  orderOf,
  STRAY,
  wildEdit,
  xmlOf,
} from "./doc-wild.ts"
import { info, mockApi, stubOf, until, wiki } from "./harness.ts"

/** The fields that everyone has open. */
const FIELDS = [FIELD, "title"]
const SYSTEM = 9_000_000
const STEPS = 25
const HANDS = [7, 5_000, 3_000_000_000]
const quiet = { error() {} } as unknown as Telemetry

afterEach(() => {
  vi.restoreAllMocks()
})

/** A page read by someone who uses plain Yjs, like a tab or the API. */
const plain = (parts: Uint8Array[] = []) => {
  const doc = new Y.Doc()
  for (const field of FIELDS) doc.getXmlFragment(field)
  doc.transact(() => {
    for (const part of parts) Y.applyUpdate(doc, part)
  })
  return doc
}

const sumIn = (doc: Y.Doc) => sumOf(rootsOf(doc))

/** The path of an edit in the room, without the network or the database. */
class Desk {
  /** The last snapshot, and the entries after it. */
  rows: Uint8Array[] = []
  /** Only listens to what the room passes on, from the start. */
  listener = plain()
  readonly inboxes: Uint8Array[][] = []
  page = new Page([])
  private readonly owners = new Map<number, string>()
  private readonly judge = new Judge({
    limits: () => LIMITS,
    clients: {
      ownerOf: (client: number) => this.owners.get(client) ?? null,
      today: () => 0,
    } as unknown as Clients,
    telemetry: quiet,
    dayIsFull: () => false,
  })

  constructor() {
    for (const field of FIELDS)
      this.keep(this.page.plant(field, "paragraph", SYSTEM))
  }

  /** Why the edit did not get in, or nothing. */
  push(sub: string, update: Uint8Array): string | null {
    try {
      const change = changeOf(update)
      const pass = this.judge.check(this.page, { sub }, change)
      if (pass.flaw !== null) return pass.flaw
      const emitted = this.page.apply(pass.change, LIMITS)
      if (emitted.length)
        for (const client of pass.fresh) this.owners.set(client, sub)
      this.keep(emitted)
      return null
    } catch (e) {
      this.page = new Page(this.rows)
      return e instanceof Unfit ? e.why : "malformed"
    }
  }

  /** The snapshot: the room reopens the page, keeps its state and says the sum. */
  rest(): string {
    this.page.reopen()
    this.rows = [this.page.state()]
    return this.page.sum()
  }

  private keep(emitted: Uint8Array[]) {
    for (const update of emitted) {
      this.rows.push(update)
      Y.applyUpdate(this.listener, update)
      for (const inbox of this.inboxes) inbox.push(update)
    }
  }
}

/** A real tab, which sometimes is slow to listen or to send, or undoes what it did. */
class Tab {
  readonly doc = plain()
  private readonly inbox: Uint8Array[] = []
  private readonly outbox: Uint8Array[] = []
  /** One per open editor, as in the client. */
  private readonly undos: Y.UndoManager[]
  private readonly desk: Desk
  private readonly sub: string
  private readonly dice: Dice
  /** How often it undoes or redoes, and how often it changes whole paragraphs. */
  private readonly habits: { undo: number; blocks: number }

  constructor(
    desk: Desk,
    sub: string,
    client: number,
    dice: Dice,
    habits = { undo: 0.15, blocks: 0 },
  ) {
    this.desk = desk
    this.sub = sub
    this.dice = dice
    this.habits = habits
    this.doc.clientID = client
    Y.applyUpdate(this.doc, desk.page.state(), "room")
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "room") this.outbox.push(update)
    })
    this.undos = FIELDS.map(
      (field) =>
        new Y.UndoManager(this.doc.getXmlFragment(field), {
          captureTimeout: 0,
        }),
    )
    desk.inboxes.push(this.inbox)
  }

  act(): string | null {
    const { dice, doc } = this
    if (dice.chance(0.7)) this.hear()
    // Sometimes in both fields at once: it becomes a single edit.
    if (dice.chance(0.9)) this.work(dice.below(FIELDS.length))
    else doc.transact(() => FIELDS.forEach((_, i) => void this.write(i)))
    return dice.chance(0.3) ? null : this.send()
  }

  private work(i: number) {
    const { dice, habits, undos } = this
    if (!dice.chance(habits.undo)) return this.write(i)
    dice.chance(0.7) ? undos[i]?.undo() : undos[i]?.redo()
  }

  private write(i: number) {
    const { dice, doc, habits } = this
    if (dice.chance(habits.blocks)) blockEdit(doc, dice, FIELDS[i])
    else honestEdit(doc, dice, FIELDS[i])
  }

  hear() {
    for (const update of this.inbox.splice(0))
      Y.applyUpdate(this.doc, update, "room")
  }

  send(): string | null {
    for (const update of this.outbox.splice(0)) {
      const flaw = this.desk.push(this.sub, update)
      if (flaw) return flaw
    }
    return null
  }
}

/** Nobody loses or gains a character, even if they see it in another place for a while. */
function compare({ page: live, rows, listener }: Desk) {
  const state = live.state()
  const alive = aliveIn(live.doc)
  expect(aliveIn(plain([state])), "the state").toBe(alive)
  expect(aliveIn(plain(rows)), "the API").toBe(alive)
  expect(aliveIn(new Page(rows).doc), "the log").toBe(alive)
  expect(aliveIn(listener), "who only listened").toBe(alive)
  const isCounted = live.weight.exceeds(state.byteLength - 1)
  expect(isCounted, "the size count").toBe(true)
}

/** After the snapshot and the sum, the page is the same everywhere. */
function heal(desk: Desk, heard: Y.Doc[] = []): number {
  const alive = aliveIn(desk.page.doc)
  const sum = desk.rest()
  const [state = new Uint8Array()] = desk.rows
  const xml = xmlOf(desk.page.doc)
  const order = orderOf(desk.page.doc)
  expect(aliveIn(desk.page.doc), "the reopened page").toBe(alive)
  for (const doc of [plain([state]), new Page([state]).doc]) {
    expect(xmlOf(doc), "the API and the room that wakes").toBe(xml)
    expect(orderOf(doc), "the order in the API").toBe(order)
    expect(sumIn(doc), "the sum in the API").toBe(sum)
  }
  const others = heard.filter((doc) => sumIn(doc) !== sum)
  for (const doc of heard)
    if (!others.includes(doc)) expect(xmlOf(doc), "the tab").toBe(xml)
  return others.length
}

/** The room keeps a snapshot, and whoever hears another sum starts over from it. */
function settle(desk: Desk): number {
  const others = heal(desk, [desk.listener])
  if (others) desk.listener = plain(desk.rows)
  return others
}

function run(seed: number): { wild: number; kept: number; stray: number } {
  const dice = new Dice(seed)
  const desk = new Desk()
  const tabs = [
    new Tab(desk, "user:ana", 100 + dice.below(1_000), dice),
    new Tab(desk, "user:bia", 1_100 + dice.below(1_000), dice),
  ]
  let [wild, kept] = [0, 0]
  for (let step = 0; step < STEPS; step++) {
    if (dice.chance(0.5)) {
      expect(dice.pick(tabs).act(), "someone with an editor").toBeNull()
    } else {
      wild++
      const update = wildEdit(desk.page.doc, dice, HANDS)
      if (desk.push("user:mal", update)) continue
      kept++
    }
    compare(desk)
    if (dice.chance(0.1)) settle(desk)
  }
  settle(desk)
  const { length: stray } = desk.page.doc.getXmlFragment(STRAY)
  return { wild, kept, stray }
}

test("a mark that arrives already deleted: whoever cleaned the formatting in another way starts over", () => {
  const MAL = 7
  const desk = new Desk()
  const put = (clock: number, pieces: Piece[], erased: Erased[] = []) => {
    expect(desk.push("user:mal", forged(MAL, clock, pieces, erased))).toBeNull()
    compare(desk)
  }
  // A bold that opens and closes with nothing inside, and then a character between the two marks.
  put(0, [
    block("paragraph"),
    { ...lines, within: [MAL, 0] },
    { ...text("a"), within: [MAL, 1] },
    { ...mark("bold", "true"), after: [MAL, 2] },
    { ...mark("bold", "null"), after: [MAL, 3] },
    { ...text("b"), after: [MAL, 4] },
  ])
  const born: Piece = {
    ...mark("bold", "true"),
    after: [MAL, 2],
    before: [MAL, 3],
  }
  put(6, [born], [[MAL, [[6, 1]]]])
  put(7, [{ ...text("x"), after: [MAL, 3], before: [MAL, 4] }])
  expect(settle(desk)).toBe(1)
  expect(settle(desk)).toBe(0)
})

/** Three tabs that write and undo, and in the end all hear each other. How many start over? */
function regrets(seed: number): number {
  const dice = new Dice(seed)
  const desk = new Desk()
  const habits = { undo: 0.4, blocks: 0.35 }
  const tabs = ["user:ana", "user:bia", "user:caio"].map((sub, i) => {
    const client = 1_000 * i + 1 + dice.below(999)
    return new Tab(desk, sub, client, dice, habits)
  })
  for (let step = 0; step < 60; step++)
    expect(dice.pick(tabs).act(), `step ${step}`).toBeNull()
  // Whoever hears a repeated format sends its cleanup, and the others hear again.
  for (let round = 0; round < 3; round++)
    for (const tab of tabs) {
      tab.hear()
      expect(tab.send(), "what was still to send").toBeNull()
    }
  for (const tab of tabs) tab.hear()
  compare(desk)
  const alive = aliveIn(desk.page.doc)
  for (const { doc } of tabs) expect(aliveIn(doc), "the tab").toBe(alive)
  return heal(
    desk,
    tabs.map(({ doc }) => doc),
  )
}

test("someone who undoes and redoes at will is never refused, and sees the page of the others", () => {
  for (let seed = 1; seed <= 300; seed++) {
    try {
      expect(regrets(seed), "who started over").toBe(0)
    } catch (cause) {
      throw new Error(`seed ${seed}`, { cause })
    }
  }
}, 60_000)

describe("edits made by hand among those of an editor", () => {
  const SEEDS = 150

  test.each([1, 2, 3, 4, 5])(
    "batch %i: nobody loses a character, and the snapshot leaves the page the same for everyone",
    (batch) => {
      let [wild, kept, stray] = [0, 0, 0]
      for (let i = 0; i < SEEDS; i++) {
        const seed = batch * 1_000_000 + i
        try {
          const done = run(seed)
          wild += done.wild
          kept += done.kept
          stray += done.stray
        } catch (cause) {
          throw new Error(`seed ${seed}`, { cause })
        }
      }
      // If almost everything were refused, or accepted, the test would prove nothing.
      expect(kept / wild).toBeGreaterThan(0.2)
      expect(kept / wild).toBeLessThan(0.8)
      expect(stray).toBeGreaterThan(0)
    },
    60_000,
  )

  test("in a real room, which sleeps and goes cold, too", async () => {
    const api = mockApi()
    for (const level of ["info", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => {})
    const name = wiki()
    const dice = new Dice(42)
    const people = [
      await DocPeer.join(name, "user:ana", { fields: FIELDS }),
      await DocPeer.join(name, "user:bia", { fields: FIELDS }),
    ]
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    people.forEach(({ doc }, i) => {
      doc.clientID = 100 + i
    })
    // A read-only person also cleans the repeated format, and the room closes whoever writes
    // without the right to.
    leo.held = []
    const everyone = [leo, ...people]
    // Whoever hears a repeated format sends its cleanup, and the page changes once more.
    const agree = async (of: (doc: Y.Doc) => string) => {
      await Promise.all(people.map((p) => p.saved()))
      const room = of(await docOf(name))
      return everyone.every(({ doc }) => of(doc) === room)
    }
    const rest = async () => {
      await limits(name, { compactMs: 0 })
      const isStill = async () =>
        (await snapshotIn(name)).sent === (await info(name)).seq
      await until(async () => (await agree(xmlOf)) && isStill(), "healed")
      await limits(name, {})
    }
    const statuses: number[] = []
    for (let i = 0; i < 200; i++) {
      const live = await docOf(name)
      if (dice.chance(0.5)) {
        const peer = dice.pick(people)
        honestEdit(peer.doc, dice, dice.pick(FIELDS))
        await peer.saved()
      } else {
        const update = wildEdit(live, dice, HANDS)
        const extra = { actor: "user:mal", by: undefined }
        const { status } = await callEdit(name, editCall(update, extra))
        statuses.push(status)
      }
      await until(() => agree(aliveIn), `same letters at ${i}`)
      if (i % 40 === 39) await rest()
    }
    expect(statuses).toContain(200)
    expect(statuses).toContain(413)
    expect(statuses.filter((status) => status >= 500)).toEqual([])
    for (const { refused, closed } of people)
      expect([refused, closed]).toEqual([undefined, null])
    const last = xmlOf(leo.doc)
    await until(async () => (await info(name)).pending === 0, "delivered")
    const { sent } = await snapshotIn(name)
    expect(sent).toBe((await info(name)).seq)
    expect(xmlOf(rebuilt(api, name))).toBe(last)
    await evictDurableObject(stubOf(name))
    expect(xmlOf(await docOf(name))).toBe(last)
    for (const peer of [leo, ...people]) peer.leave()
    await cool(name)
    expect(xmlOf(await docOf(name))).toBe(last)
  }, 60_000)
})
