import { evictDurableObject } from "cloudflare:test"
import { Close } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { LIMITS } from "../src/doc/limits.ts"
import {
  append,
  authors,
  bodyOf,
  callEdit,
  cool,
  DocPeer,
  docOf,
  editCall,
  editOn,
  FIELD,
  replay,
  rowsOf,
  snapshotIn,
  textOf,
  Y,
} from "./doc-peer.ts"
import { seeded } from "./doc-wild.ts"
import {
  abort,
  expire,
  type FakeApi,
  info,
  inside,
  kick,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

const STORM_MS = 4_000
/** On a slow machine, four seconds would be too few acts to prove anything. */
const ACTS = 200
const LONG = 20_000

// In place of the real ones, and not in the live room: a crash of the room would bring the others
// back.
Object.assign(LIMITS, {
  ...{ compactMs: 50, quietMs: 100, guestMs: 50 },
  ...{ pruneAboveBytes: 0, pruneRows: 20 },
})

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  for (const level of ["info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

type Random = () => number

const FIELDS = [FIELD, "title"]
/**
 * Only what someone typed is undone: undoing a delete would bring back characters of others in
 * their name.
 */
const TYPED = "typed"

/** A person who closes and opens the page without ever throwing away what they wrote. */
class Writer {
  peer: DocPeer | null = null
  readonly closes: number[] = []
  readonly actor: string
  private readonly name: string
  private readonly letter: string
  private readonly random: Random
  /** Each time it starts over brings another document, and in it there is nothing to undo. */
  private readonly undos = new WeakMap<Y.Doc, Y.UndoManager[]>()
  undone = 0

  constructor(name: string, actor: string, letter: string, random: Random) {
    this.name = name
    this.actor = actor
    this.letter = letter
    this.random = random
  }

  get isUp(): boolean {
    return this.peer !== null && this.peer.closed === null
  }

  async up() {
    const { peer, name, actor } = this
    if (this.isUp) return
    if (peer?.closed) this.closes.push(peer.closed.code)
    const next = peer?.back() ?? DocPeer.open(name, actor, { fields: FIELDS })
    this.peer = await next.catch(() => peer)
  }

  private at(length: number): number {
    return Math.floor(this.random() * length)
  }

  private change(work: (text: Y.XmlText) => void, origin?: string) {
    const { peer } = this
    const field = FIELDS[this.at(FIELDS.length)] ?? FIELD
    if (!peer?.doc.getXmlFragment(field).length) return
    this.undosOf(peer.doc)
    peer.doc.transact(() => work(bodyOf(peer.doc, field)), origin)
  }

  /** One per field, as each editor has its own. */
  private undosOf(doc: Y.Doc): Y.UndoManager[] {
    const known = this.undos.get(doc)
    const all =
      known ??
      FIELDS.map((field) => {
        const trackedOrigins = new Set([TYPED])
        const options = { captureTimeout: 0, trackedOrigins }
        return new Y.UndoManager(doc.getXmlFragment(field), options)
      })
    this.undos.set(doc, all)
    return all
  }

  type() {
    for (let i = this.at(4); i >= 0; i--)
      this.change((text) => {
        text.insert(this.at(text.length + 1), this.letter)
      }, TYPED)
  }

  regret() {
    const { peer } = this
    const undo = peer && this.undosOf(peer.doc)[this.at(FIELDS.length)]
    const step = this.random() < 0.6 ? undo?.undo() : undo?.redo()
    if (step) this.undone++
  }

  erase() {
    this.change((text) => {
      if (text.length > 20) text.delete(this.at(text.length - 3), 3)
    })
  }

  paint() {
    this.change((text) => {
      const bold = this.random() < 0.5 || null
      if (text.length > 10) text.format(this.at(text.length - 6), 6, { bold })
    })
  }

  leave() {
    if (this.isUp) this.peer?.leave()
  }
}

/** An agent that insists on each edit with the same `op`, as the API does. */
class Agent {
  readonly words: string[] = []
  private count = 0
  private readonly open: { word: string; call: object }[] = []
  private readonly name: string

  constructor(name: string) {
    this.name = name
  }

  async write() {
    // Counted before waiting: two writes that cross cannot have the same name.
    const count = this.count++
    const word = `[${count}]`
    const field = FIELDS[count % FIELDS.length]
    const update = editOn(await docOf(this.name), append(word, field))
    this.open.push({ word, call: editCall(update) })
    this.words.push(word)
    await this.insist()
  }

  async insist(): Promise<number> {
    for (const { word, call } of [...this.open]) {
      const fresh = { ...call, iat: Date.now() + 1 }
      const { status } = await callEdit(this.name, fresh)
      if (status !== 200) continue
      const at = this.open.findIndex((o) => o.word === word)
      if (at >= 0) this.open.splice(at, 1)
    }
    return this.open.length
  }
}

const same = (a: Y.Doc, b: Y.Doc) =>
  Y.equalSnapshots(Y.snapshot(a), Y.snapshot(b)) &&
  FIELDS.every((field) => textOf(a, field) === textOf(b, field))

test.each([1, 2, 3, 4])(
  "in storm %i nobody loses a character, and everyone ends with the same page",
  async (seed) => {
    const name = wiki()
    const random = seeded(seed)
    const pick = <T>(options: readonly T[]): T =>
      options[Math.floor(random() * options.length)] as T
    const people = ["a", "b", "c"].map(
      (letter) => new Writer(name, `user:${letter}`, letter, random),
    )
    const agent = new Agent(name)
    const jobs: Promise<unknown>[] = []
    const later = (job: Promise<unknown>) => void jobs.push(job.catch(() => {}))
    let snapshots = true
    const real = api.handle.bind(api)
    api.handle = async (request) => {
      await wait(random() * 30)
      const refused = !snapshots && request.url.endsWith("/snapshot")
      return refused ? new Response("", { status: 503 }) : real(request)
    }
    const weather: (() => unknown)[] = [
      () => {
        api.sync = pick(["ok", "ok", "down", "drop-ack"])
      },
      () => {
        api.state = pick(["ok", "ok", "ok", "down"])
      },
      () => {
        snapshots = pick([true, true, false])
      },
      () => {
        const evicted = evictDurableObject(stubOf(name))
        later(evicted)
        return Promise.race([evicted, wait(1_000)])
      },
      () => abort(name),
      () => later(expire(name)),
      () => later(kick(name, pick(["user:a", "user:b", "agent:writer", "*"]))),
    ]
    const acts: (() => unknown)[] = [
      ...Array(3).fill(() => pick(people).type()),
      () => pick(people).erase(),
      () => pick(people).paint(),
      ...Array(2).fill(() => pick(people).regret()),
      ...Array(2).fill(() => pick(people).up()),
      () => pick(people).leave(),
      () => later(agent.write()),
      () => later(agent.insist()),
    ]
    await Promise.all(people.map((p) => p.up()))
    const end = Date.now() + STORM_MS
    for (let i = 0; i < ACTS || Date.now() < end; i++) {
      const act = random() < 0.2 ? pick(weather) : pick(acts)
      await Promise.resolve(act()).catch(() => {})
      await wait(random() * 25)
    }
    await Promise.race([Promise.all(jobs), wait(5_000)])

    api.sync = "ok"
    api.state = "ok"
    snapshots = true
    await until(
      async () => {
        await Promise.all(people.map((p) => p.up()))
        const left = await agent.insist().catch(() => 1)
        const docs = people.flatMap((p) => (p.isUp && p.peer ? p.peer.doc : []))
        const [first, ...rest] = docs
        return (
          left === 0 &&
          docs.length === people.length &&
          first !== undefined &&
          rest.every((doc) => same(first, doc)) &&
          same(first, await docOf(name))
        )
      },
      "everyone has the same page",
      LONG,
    )
    const last = await docOf(name)
    const text = textOf(last)
    for (const field of FIELDS)
      expect(bodyOf(last, field).length, field).toBeGreaterThan(0)
    expect(people.reduce((sum, p) => sum + p.undone, 0)).toBeGreaterThan(0)
    expect(agent.words.length).toBeGreaterThan(0)
    expect(people.flatMap((p) => p.closes).length).toBeGreaterThan(0)
    const all = FIELDS.map((field) => textOf(last, field)).join("\n")
    for (const word of agent.words)
      expect(all.split(word), word).toHaveLength(2)
    await until(
      async () => {
        await expire(name).catch(() => {})
        const { seq, acked } = await info(name)
        return acked === seq
      },
      "delivered",
      LONG,
    )
    expect((await info(name)).stopped).toBeNull()
    expect(same(replay(api.log(name)), last), "the log alone").toBe(true)
    for (const [actor, letters] of Object.entries(authors(api.log(name))))
      if (actor.startsWith("user:"))
        expect([...new Set(letters)]).toEqual([actor.at(-1)])

    for (const { peer, closes } of people) {
      expect(peer?.refused).toBeUndefined()
      for (const wrong of [Close.bad_message, Close.too_big, Close.limited])
        expect(closes).not.toContain(wrong)
      peer?.leave()
    }
    // The memory of the kicks would hold the room for two minutes.
    await inside(name, (sql) => sql.exec("DELETE FROM kicks"))
    await cool(name)
    const late = await DocPeer.join(name, "user:d")
    expect(same(late.doc, last), "cold").toBe(true)
    late.push(editOn(late.doc, append("end")))
    await late.saved()
    await until(
      async () => (await snapshotIn(name)).sent === (await info(name)).seq,
      "snapshot sent",
    )
    late.leave()
    await cool(name)
    const again = await DocPeer.join(name, "user:d")
    expect(await rowsOf(name)).toBe(0)
    expect(again.text).toBe(`${text}\nend`)
    expect(textOf(again.doc, "title")).toBe(textOf(last, "title"))
  },
  90_000,
)
