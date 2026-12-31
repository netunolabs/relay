import { setTimeout as sleep } from "node:timers/promises"
import { fromBase64 } from "@netunolabs/relay-contract"
import * as Y from "yjs"
import type { OpenDoc } from "../../../packages/cli/src/cloud/smoke/open-doc.ts"
import { editAsAgent, paragraph } from "../api/edits.ts"
import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { newRoom, reboot, Tab } from "./tab.ts"

const MOVES = 400
// With this outside the local snapshot, the room takes another at once, and sends everyone the sum.
const SNAPSHOT_BYTES = 1_000_000
const WORDS = ["tide ", "sea", " winds", "sun, ", "é", " boat ", "x"]

type Dice = (sides: number) => number

/** Always the same sequence for the same number: Tommy Ettinger's mulberry32. */
function diceOf(seed: number): Dice {
  let a = seed
  return (sides) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * sides)
  }
}

const FIELDS = ["default", "notes"]
const xmlOf = (doc: Y.Doc | null) =>
  FIELDS.map((field) => doc?.getXmlFragment(field).toString()).join("\n")

/** Someone who writes, deletes, formats and undoes, without waiting for anyone. */
class Writer {
  readonly open: OpenDoc
  readonly doc: Y.Doc
  private readonly past: Y.UndoManager
  private readonly dice: Dice

  constructor(open: OpenDoc, dice: Dice) {
    const { doc } = open.view
    if (!doc) throw new Error("the doc did not open")
    this.open = open
    this.doc = doc
    this.dice = dice
    const all = FIELDS.map((field) => doc.getXmlFragment(field))
    this.past = new Y.UndoManager(all, { captureTimeout: 20 })
  }

  move() {
    const what = this.dice(20)
    if (what < 3) this.goBack(what < 2)
    else this.doc.transact(() => this.change(what))
  }

  // Yjs throws on an undo inside a block that came back and left again. The doc stays whole,
  // and the end of the story checks that.
  private goBack(undoes: boolean) {
    try {
      if (undoes) this.past.undo()
      else this.past.redo()
    } catch (e) {
      if (!(e instanceof TypeError)) throw e
    }
  }

  /** Waits for all it wrote to reach the room, with nothing refused or started over. */
  async finish() {
    const { open, doc } = this
    const why = new Set<string>()
    const done = async () => {
      // There is no IndexedDB here: with unmerged text only in the tab, it never says it saved.
      for (const w of await open.discardAll()) why.add(w)
      return open.isReady && open.view.save === "saved"
    }
    await until(done, "the saved doc", { ms: 30_000 })
    why.delete("overwritten")
    same([...why], [], "what the room refused")
    expect(open.view.doc === doc, "the doc started over")
  }

  private change(what: number) {
    const { dice } = this
    const body = this.doc.getXmlFragment(FIELDS[dice(FIELDS.length)])
    const text = body.length ? this.textAt(body, dice(body.length)) : null
    if (!text || what < 5) return this.addBlock(body)
    if (what === 5 && body.length > 3)
      return body.delete(dice(body.length - 1), 1 + dice(2))
    const at = dice(text.length + 1)
    const count = Math.min(1 + dice(6), text.length - at)
    if (what < 9 && count) return text.delete(at, count)
    if (what < 11 && count)
      return text.format(at, count, { bold: dice(2) ? true : null })
    text.insert(at, WORDS[dice(WORDS.length)] ?? "")
  }

  private textAt(body: Y.XmlFragment, index: number): Y.XmlText | null {
    const block = body.get(index)
    const text = block instanceof Y.XmlElement ? block.get(0) : null
    return text instanceof Y.XmlText ? text : null
  }

  private addBlock(body: Y.XmlFragment) {
    const block = new Y.XmlElement("paragraph")
    block.insert(0, [new Y.XmlText("next ")])
    body.insert(this.dice(body.length + 1), [block])
  }
}

/** What each side has: the screens, the room and the API. */
async function sides(backstage: Backstage, room: string, writers: Writer[]) {
  const { data: state } = await backstage.relay.room(room).getDoc()
  const inRoom = new Y.Doc()
  Y.applyUpdate(inRoom, fromBase64(state))
  const inApi = new Y.Doc()
  const { rows, snapshot } = await backstage.store.doc(room)
  if (snapshot) Y.applyUpdate(inApi, fromBase64(snapshot.data))
  for (const { seq, kind, data } of rows.values())
    if (kind === "update" && seq > (snapshot?.upto ?? 0))
      Y.applyUpdate(inApi, fromBase64(data))
  const onScreen = writers.map((w) => w.open.view.doc)
  return [...onScreen, inRoom, inApi].map(xmlOf)
}

async function tell(backstage: Backstage, seed: number) {
  const room = newRoom()
  const dice = diceOf(seed)
  const tabs = ["ana", "bia", "carla"].map((name) => new Tab(backstage, name))
  try {
    const opened = tabs.map((tab) =>
      Promise.all(FIELDS.map((field) => tab.write(room, { field }))),
    )
    const docs = await Promise.all(opened)
    const writers = docs.map(([doc]) => new Writer(doc as OpenDoc, dice))
    for (let i = 1; i <= MOVES; i++) {
      writers[dice(writers.length)]?.move()
      if (i % 130 === 0) await reboot(backstage, room)
      const kicked = i % 90 === 0 && tabs[dice(tabs.length)]
      if (kicked) await backstage.allow(kicked.person, room, "write")
      if (dice(3) === 0) await sleep(dice(20))
    }
    await Promise.all(writers.map((w) => w.finish()))
    await editAsAgent(backstage, {
      ...{ agent: "agent:writer", name: "Writer", editor: 1 },
      ...{ room, by: "user:ana" },
      change: (body) => body.push([paragraph("a".repeat(SNAPSHOT_BYTES))]),
    })
    const alike = async () =>
      new Set(await sides(backstage, room, writers)).size === 1
    const why = "the same doc on every side"
    await until(alike, why, { ms: 30_000, every: 500 })
    const drops = tabs.map((tab) => tab.drops(room).length)
    expect(!drops.includes(0), "someone did not drop")
    const healed = writers.filter((w) => w.open.view.doc !== w.doc).length
    return `${drops.join(", ")} drops${healed ? `, ${healed} started over` : ""}`
  } finally {
    for (const tab of tabs) tab.leave()
  }
}

/** Three people in two fields, without a stop, while the room and the connections crash. */
export async function story(backstage: Backstage, step: Step) {
  const seeds = (process.env.SEEDS ?? "1,2").split(",").map(Number)
  for (const seed of seeds)
    await step(`three people, drops and undo (seed ${seed})`, () =>
      tell(backstage, seed),
    )
}
