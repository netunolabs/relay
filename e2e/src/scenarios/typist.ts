import { setTimeout as sleep } from "node:timers/promises"
import type * as Y from "yjs"
import type { OpenDoc } from "../../../packages/cli/src/cloud/smoke/open-doc.ts"
import { paragraph } from "../api/edits.ts"
import type { Backstage } from "../backstage.ts"
import { beat } from "../measure.ts"
import { expect, same } from "../steps.ts"
import { alike, delivered, inApi } from "./doc.ts"
import type { Tab } from "./tab.ts"

/** One alphabet per person: what each one typed can be told apart in the doc. */
const HANDS: Record<string, string> = {
  ana: "abcdefghijklmnopqrstuvwxyz",
  bia: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  caio: "αβγδεζηθικλμνξοπρστυφχψω",
  davi: "бвгджзийклмнптфцчшщъыьэюя",
}
export const EVERYONE = Object.keys(HANDS)

/** How many characters they type between two pauses, on average. */
const BURST = 8
/** The room takes 2 s to save, and the screen says it after 2 more seconds without a change. */
const REST_MS = 5_000

interface Way {
  /** Pauses now and then, until the screen says that it saved. */
  rests?: boolean
}

/** Someone who types one character at a time, at the end of the doc or on a line of their own. */
export class Typist {
  readonly name: string
  readonly doc: OpenDoc
  typed = 0
  /** How many of these characters the screen has said are saved. */
  saved = 0
  private readonly letters: string
  private line: Y.XmlText | null = null

  constructor(name: string, doc: OpenDoc) {
    this.name = name
    this.doc = doc
    this.letters = HANDS[name] ?? ""
    doc.session.subscribe(() => {
      if (doc.view.save === "saved") this.saved = this.typed
    })
  }

  static async at(tab: Tab, room: string): Promise<Typist> {
    return new Typist(tab.name, await tab.write(room))
  }

  /** Opens a line for this person, who from now on only types there. */
  sitApart() {
    const line = paragraph("")
    this.doc.view.doc?.getXmlFragment(this.doc.field).push([line])
    this.line = line.get(0) as Y.XmlText
  }

  async type(stop: AbortSignal, { rests }: Way = {}) {
    for (; !stop.aborted; await beat()) {
      expect(this.doc.own.isEditable, `the editor of ${this.name} is locked`)
      const letter = this.letters[this.typed % this.letters.length] ?? ""
      if (this.line) this.line.insert(this.line.length, letter)
      else this.doc.type(letter)
      this.typed++
      if (rests && Math.random() < 1 / BURST)
        await sleep(REST_MS, null, { signal: stop }).catch(() => {})
    }
  }

  /**
   * Checks that what this person typed is there, in order and only once. What goes past `least` may
   * be missing from the end. Returns how many characters it found.
   */
  check(text: string, least = this.typed): number {
    const mine = [...text].filter((letter) => this.letters.includes(letter))
    const times = Math.ceil(this.typed / this.letters.length)
    const all = this.letters.repeat(times).slice(0, this.typed)
    const isInOrder = all.startsWith(mine.join(""))
    expect(isInOrder, `the characters of ${this.name} are out of order`)
    const got = `${mine.length} characters of ${this.typed}`
    expect(mine.length >= least, `${this.name}: ${got}, not ${least}`)
    return mine.length
  }
}

/** Everyone types until the signal. */
export function typing(people: Typist[], stop: AbortSignal, way?: Way) {
  const all = Promise.all(people.map((one) => one.type(stop, way)))
  // Whoever gets locked fails the step that waits for them, not the process.
  all.catch(() => {})
  return {
    all,
    /** Waits for this while everyone types. */
    meanwhile: <T>(work: Promise<T>) =>
      Promise.race([work, all.then(() => work)]),
  }
}

/**
 * With everyone still, checks that the screens and the API have the same doc, with each character
 * only once. Returns how many there are.
 */
export async function settled(
  backstage: Backstage,
  room: string,
  people: Typist[],
): Promise<number> {
  const docs = people.map(({ doc }) => doc)
  await Promise.all(docs.map((doc) => doc.saved(30_000)))
  await alike(docs, 30_000)
  const text = docs[0]?.text ?? ""
  const letters = people.reduce((sum, one) => sum + one.check(text), 0)
  same(text.replaceAll("\n", "").length, letters, "the length of the doc")
  const unmerged = docs.flatMap((doc) => doc.unmerged)
  same(unmerged, [], "the unmerged text")
  await delivered(backstage, room, 60_000)
  expect(
    (await inApi(backstage, room)) === text,
    "the doc in the API is different",
  )
  return letters
}
