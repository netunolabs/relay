import "fake-indexeddb/auto"
import { IDBFactory } from "fake-indexeddb"
import { vi } from "vitest"
import * as Y from "yjs"
import {
  type DocOptions,
  type DocView,
  docIn,
  type FieldView,
} from "../src/doc/index.ts"
import type { DocSession } from "../src/doc/session.ts"
import type { Sheet } from "../src/doc/sheet.ts"
import type { UnmergedTexts } from "../src/doc/unmerged.ts"
import {
  type Handle,
  RelayClient,
  type RelayIssue,
  type Room,
  TicketError,
} from "../src/index.ts"
import { kill } from "./broken-disk.ts"
import { type FakeRoom, FIELD, LATENCY, textOf, Wire } from "./doc-room.ts"

const STEP = 5

/** A step of the fake database. */
export const turn = () => new Promise<void>((done) => setImmediate(done))

/** Passes the time, giving a turn to the fake database, which does not run on the clock. */
export async function pass(ms: number) {
  for (let t = 0; t < ms; t += STEP) {
    await vi.advanceTimersByTimeAsync(STEP)
    for (let i = 0; i < 4; i++) await turn()
  }
}

/** Passes the time until this holds. */
export async function until(check: () => unknown, what: string, ms = 30_000) {
  for (let t = 0; t < ms; t += STEP) {
    if (check()) return
    await pass(STEP)
  }
  if (!check()) throw new Error(`did not happen: ${what}`)
}

/** `localStorage`, which Node does not have. */
class FakeStorage {
  [key: string]: unknown
  getItem(key: string): string | null {
    return Object.hasOwn(this, key) ? String(this[key]) : null
  }
  setItem(key: string, value: string) {
    this[key] = String(value)
  }
  removeItem(key: string) {
    delete this[key]
  }
}

/** The doc arrives long after the room says which document it is. */
export function answerSlowly() {
  const { say } = Wire.prototype
  vi.spyOn(Wire.prototype, "say").mockImplementation(function (
    this: Wire,
    frame,
  ) {
    const isText = frame instanceof Uint8Array
    setTimeout(() => say.call(this, frame), isText ? 100 : 0)
  })
}

const tabs: Tab[] = []
const keepers = new Set<UnmergedTexts>()

/** A tab that died stops insisting on writing. */
const silence = (unmerged: UnmergedTexts) =>
  Object.assign(unmerged, { sync: async () => {} })

export function setUp() {
  const toFake = ["setTimeout", "clearTimeout", "setInterval", "clearInterval"]
  vi.useFakeTimers({ toFake: [...toFake, "Date"] as "Date"[] })
  vi.spyOn(Math, "random").mockReturnValue(0.1)
  vi.stubGlobal("WebSocket", Wire)
  vi.stubGlobal("indexedDB", new IDBFactory())
  vi.stubGlobal("localStorage", new FakeStorage())
  Wire.all = []
}

export async function tearDown() {
  for (const tab of tabs.splice(0)) tab.close()
  await pass(100)
  // Unmerged text that a test left unwritten does not show up in the next one.
  for (const unmerged of keepers) silence(unmerged)
  keepers.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
}

type Work = (doc: Y.Doc) => void

export const bodyOf = (doc: Y.Doc, field = FIELD) => doc.getXmlFragment(field)

const lastBlock = (doc: Y.Doc, field?: string) =>
  bodyOf(doc, field).toArray().at(-1) as Y.XmlElement

export function lastText(doc: Y.Doc, field?: string): Y.XmlText {
  const last = lastBlock(doc, field).toArray().at(-1)
  if (last instanceof Y.XmlText) return last
  const text = new Y.XmlText()
  lastBlock(doc, field).push([text])
  return text
}

export const typing =
  (text: string, field?: string): Work =>
  (doc) => {
    const last = lastText(doc, field)
    last.insert(last.length, text)
  }

export const erasing =
  (count: number, field?: string): Work =>
  (doc) => {
    const last = lastText(doc, field)
    last.delete(last.length - count, count)
  }

export function block(name: string, text = "", attrs = {}): Y.XmlElement {
  const element = new Y.XmlElement(name)
  for (const [key, value] of Object.entries(attrs))
    element.setAttribute(key, value as string)
  if (text) element.insert(0, [new Y.XmlText(text)])
  return element
}

export const adding =
  (element: () => Y.XmlElement, field?: string): Work =>
  (doc) =>
    bodyOf(doc, field).push([element()])

export const breaking: Work = (doc) =>
  lastBlock(doc).push([new Y.XmlElement("hardBreak"), new Y.XmlText()])

/** Someone replaces the whole field with another text. */
export const replacing =
  (text: string, field?: string): Work =>
  (doc) => {
    bodyOf(doc, field).delete(0, bodyOf(doc, field).length)
    bodyOf(doc, field).insert(0, [block("heading", text)])
  }

export interface TabOptions {
  /** The editor version of this tab. */
  editor?: number
  atoms?: DocOptions["atoms"]
  /** The fields with an open editor. */
  fields?: string[]
  online?: boolean
  /** The ticket route answers. */
  api?: boolean
}

/** A tab open in a room's doc, with a fake editor in each field. */
export class Tab {
  readonly id = `t${tabs.length}`
  readonly room: FakeRoom
  readonly person: string
  readonly handle: Handle<DocSession>
  readonly client: RelayClient
  /** The room seen from inside the client. */
  readonly inside: Room
  readonly issues: RelayIssue[] = []
  /** What the screen showed, starting with what was there before it opened. */
  readonly views: DocView[]
  online: boolean
  api: boolean
  asked = 0
  private readonly options: TabOptions

  constructor(room: FakeRoom, person: string, options: TabOptions = {}) {
    const { online = true, api = true, editor = 1, atoms = [] } = options
    const { fields = [FIELD] } = options
    this.room = room
    this.person = `user:${person}`
    this.online = online
    this.api = api
    this.options = options
    this.client = new RelayClient({
      person: this.person,
      ticket: () => this.ticket(),
      graceMs: 0,
    })
    this.inside = this.client.room(room.name).it
    this.inside.onIssue.add((issue) => this.issues.push(issue))
    this.handle = docIn(this.inside, { editorVersion: editor, atoms })
    this.views = [this.view]
    this.handle.subscribe(() => {
      this.views.push(this.view)
      const { unmerged } = this.inner
      if (unmerged) keepers.add(unmerged)
    })
    for (const field of fields) this.session.openField(field)
    tabs.push(this)
  }

  /** Opens and waits for the room. */
  static async open(room: FakeRoom, person: string, options?: TabOptions) {
    const tab = new Tab(room, person, options)
    await tab.enters()
    return tab
  }

  get session(): DocSession {
    return this.handle.it
  }

  get view(): DocView {
    return this.handle.get()
  }

  get text(): string {
    return this.textIn(FIELD)
  }

  textIn(field: string): string {
    return this.view.doc ? textOf(this.view.doc, field) : ""
  }

  /** What the screen knows about a field with an open editor. */
  field(name = FIELD): FieldView {
    const view = this.view.fields.get(name)
    if (!view) throw new Error(`no editor in ${name}`)
    return view
  }

  get isReady(): boolean {
    return this.field().isReady
  }

  get isEditable(): boolean {
    return this.field().isEditable
  }

  /** How many times the screen was notified with nothing changed. */
  get echoes(): number {
    const seen = this.views.map(({ doc: _, provider: __, fields, ...view }) =>
      JSON.stringify([view, ...fields]),
    )
    return seen.filter((view, i) => view === seen[i - 1]).length
  }

  get unmerged(): string[] {
    return this.view.unmerged.map((d) => d.text)
  }

  get phase(): string {
    const { status } = this.view
    return "reason" in status
      ? `${status.phase}:${status.reason}`
      : status.phase
  }

  get doc(): Y.Doc {
    const { doc } = this.view
    if (!doc) throw new Error("no doc")
    return doc
  }

  private get inner() {
    return this.session as unknown as {
      sheet: Sheet | null
      unmerged: UnmergedTexts | null
    }
  }

  get sheet(): Sheet {
    const { sheet } = this.inner
    if (!sheet) throw new Error("no sheet")
    return sheet
  }

  get leftovers(): UnmergedTexts {
    const { unmerged } = this.inner
    if (!unmerged) throw new Error("no unmerged")
    return unmerged
  }

  get wires(): Wire[] {
    return Wire.all.filter((w) => w.tab === this.id)
  }

  get wire(): Wire {
    const wire = this.wires.at(-1)
    if (!wire) throw new Error("no wire")
    return wire
  }

  /** How many times this tab asked for the doc: each restart is one more. */
  get opens(): number {
    const all = this.wires.flatMap((wire) => wire.openings.map(({ n }) => n))
    return new Set(all).size
  }

  /** Until it enters, and each open field has started. */
  enters() {
    const isBorn = ({ isEditable, isRefused }: FieldView) =>
      isEditable || isRefused
    const here = () =>
      this.phase.includes("readonly") ||
      (this.phase === "live" && [...this.view.fields.values()].every(isBorn))
    return until(here, `${this.person} enters`)
  }

  /** Until the room has everything this tab wrote. */
  saves() {
    return until(() => this.view.save === "saved", `${this.person} saves`)
  }

  /** Until this browser has kept what the room does not have yet. */
  stores() {
    return until(() => this.view.save === "local", `${this.person} stores`)
  }

  sees(text: string, field = FIELD) {
    const shows = () => this.textIn(field).includes(text)
    return until(shows, `${this.person} sees ${text}`)
  }

  offers(...texts: string[]) {
    const same = () => JSON.stringify(this.unmerged) === JSON.stringify(texts)
    return until(same, `offers ${texts}, not ${this.unmerged}`)
  }

  /** What the person does: a locked editor does not allow it. */
  edit(work: Work, field = FIELD): boolean {
    if (!this.field(field).isEditable) return false
    this.sneak(work)
    return true
  }

  /** What the editor changes by itself, without seeing that it is locked. */
  sneak(work: Work) {
    this.doc.transact(() => work(this.doc), "editor")
  }

  type(text: string, field = FIELD) {
    if (!this.edit(typing(text, field), field))
      throw new Error(`${this.person} is locked`)
  }

  goOffline() {
    this.online = false
    this.wires.at(-1)?.cut()
  }

  goOnline() {
    this.online = true
  }

  close() {
    this.client.close()
  }

  /** The browser kills the tab: nothing else from it runs. */
  crash() {
    const { copy, provider } = this.sheet
    const { db } = copy as unknown as { db: IDBDatabase | null }
    if (db) kill(db)
    copy.freeze()
    copy.release()
    const unmerged = this.leftovers as unknown as {
      db: Promise<IDBDatabase | null> | null
    }
    void unmerged.db?.then((opened) => opened && kill(opened))
    silence(this.leftovers)
    this.wires.at(-1)?.cut()
    provider.halt()
    this.close()
  }

  async reload(options: TabOptions = {}): Promise<Tab> {
    this.close()
    await pass(50)
    return new Tab(this.room, this.person.replace("user:", ""), {
      ...this.options,
      ...options,
    })
  }

  private async ticket() {
    this.asked++
    await new Promise((done) => setTimeout(done, LATENCY))
    const { room, person, id } = this
    if (!this.online || !this.api) throw new Error("offline")
    const access = room.access.get(person) ?? "write"
    if (access !== "write" && access !== "read") throw new TicketError(access)
    const ticket = [person, access, id].join("|")
    return { ticket, url: "wss://relay.test", room: room.name, level: access }
  }
}
