import type { Handle, RoomStatus } from "@netunolabs/relay-client"
import type {
  DocSession,
  DocView,
  FieldView,
  UnmergedText,
} from "@netunolabs/relay-client/doc"
import * as Y from "yjs"
import { phasesOf, until } from "./watch.ts"

const lineOf = (block: unknown) =>
  block instanceof Y.XmlElement
    ? block
        .toArray()
        .map((t) => (t instanceof Y.XmlText ? t.toJSON() : ""))
        .join("")
    : ""

/** The editor blocks of a field, one per line, without the formatting. */
export const textOf = (doc: Y.Doc | null, field = "default"): string =>
  (doc?.getXmlFragment(field).toArray() ?? []).map(lineOf).join("\n")

/** A field of the doc open in a tab, with Yjs in place of the editor. */
export class OpenDoc {
  readonly session: DocSession
  readonly field: string
  readonly phases: string[]
  private readonly name: string

  constructor(name: string, handle: Handle<DocSession>, field: string) {
    this.name = name
    this.field = field
    this.session = handle.it
    this.phases = phasesOf(handle.it)
    handle.subscribe(() => {})
    this.session.openField(field)
  }

  get view(): DocView {
    return this.session.get()
  }

  get own(): FieldView {
    return this.session.viewOf(this.field)
  }

  get isReady(): boolean {
    return this.own.isReady
  }

  get text(): string {
    return textOf(this.view.doc, this.field)
  }

  get unmerged(): readonly UnmergedText[] {
    return this.view.unmerged
  }

  is(phase: RoomStatus["phase"], ms?: number) {
    const now = () => this.view.status.phase === phase
    const got = () => `${phase} (got: ${this.phases.join(", ")})`
    return until(now, phase, ms ? { ms } : {}).catch(() => {
      throw new Error(`${this.name}: the doc did not become ${got()}`)
    })
  }

  sees(text: string, ms?: number) {
    const seen = () => this.text.includes(text)
    return until(seen, `${this.name} seeing "${text}"`, ms ? { ms } : {})
  }

  /** Writes at the end of the last editor block, one edit at a time. */
  type(text: string) {
    const last = this.last()
    last.insert(last.length, text)
  }

  /** Deletes from the end of the last editor block. */
  erase(count: number) {
    const last = this.last()
    last.delete(last.length - count, count)
  }

  saved(ms?: number) {
    const done = () => this.view.save === "saved" && this.isReady
    const why = `${this.name}: the doc being saved`
    return until(done, why, ms ? { ms } : {})
  }

  /** Discards the unmerged text, and says why each piece was left out. */
  async discardAll(): Promise<string[]> {
    const { unmerged } = this
    for (const { id } of unmerged) await this.session.discard(id)
    return unmerged.map(({ why }) => why)
  }

  private last(): Y.XmlText {
    const { doc } = this.view
    const block = doc?.getXmlFragment(this.field).toArray().at(-1)
    if (!(block instanceof Y.XmlElement))
      throw new Error(`${this.name}: the field has no editor block`)
    const last = block.toArray().at(-1)
    if (last instanceof Y.XmlText) return last
    const text = new Y.XmlText()
    block.push([text])
    return text
  }
}
