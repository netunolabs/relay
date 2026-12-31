import * as Y from "yjs"
import {
  type Deletes,
  hasUnsent,
  isUnsent,
  type Ledger,
  unsentOf,
} from "./clocks.ts"
import { fieldsOf } from "./fields.ts"

/** A block as Tiptap reads it: it goes straight into `insertContent`. */
export interface UnmergedBlock {
  type: string
  attrs?: Record<string, unknown>
  content?: UnmergedBlock[]
  text?: string
  marks?: { type: string; attrs?: Record<string, unknown> }[]
}

/** Which characters and blocks they are, in Yjs: from clock `from` to just before `to`. */
export type Span = [client: number, from: number, to: number]

/** A text the person wrote, taken from the document. */
export interface Excerpt {
  /** The field it is from. Null: the block it was in is gone. */
  field: string | null
  text: string
  blocks: UnmergedBlock[]
  /** @internal */
  spans: Span[]
}

export interface Reading {
  /** The blocks worth keeping as unmerged text even when empty, like an image. */
  atoms: ReadonlySet<string>
}

export const NOTHING: Excerpt = {
  ...{ field: null, text: "", blocks: [], spans: [] },
}

type Parent = Y.XmlFragment | Y.XmlElement
type Picks = (id: Y.ID) => boolean

interface Kept {
  blocks: UnmergedBlock[]
  spans: Span[]
  /** It has text, or a block that is worth keeping by itself. */
  worth: boolean
}

// y-tiptap adds a digest to the name of a mark that can repeat in the same span.
const HASHED = /--[a-zA-Z0-9+/=]{8}$/

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null

const attrsOf = (attrs: unknown) =>
  isRecord(attrs) && Object.keys(attrs).length ? { attrs } : {}

function marksOf(marks: ReadonlyMap<string, unknown>): Partial<UnmergedBlock> {
  if (!marks.size) return {}
  const list = [...marks].map(([name, attrs]) => ({
    type: name.replace(HASHED, ""),
    ...attrsOf(attrs),
  }))
  return { marks: list }
}

function mark(marks: Map<string, unknown>, { key, value }: Y.ContentFormat) {
  if (value === null) marks.delete(key)
  else marks.set(key, value)
}

export function mergedSpans(spans: readonly Span[]): Span[] {
  const out: Span[] = []
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (const [client, from, to] of sorted) {
    const last = out.at(-1)
    if (last && last[0] === client && from <= last[2])
      last[2] = Math.max(last[2], to)
    else out.push([client, from, to])
  }
  return out
}

/** The unbroken pieces of an item that the room does not have. */
function piecesOf(
  { id: { client, clock }, length }: Y.Item,
  ledger: Ledger,
  picks: Picks,
): [from: number, to: number][] {
  const [first, end] = unsentOf(ledger, client)
  const out: [number, number][] = []
  for (let i = Math.max(first, clock); i < Math.min(end, clock + length); i++) {
    if (!picks(Y.createID(client, i))) continue
    const last = out.at(-1)
    if (last?.[1] === i) last[1]++
    else out.push([i, i + 1])
  }
  return out
}

/** Reads what is left to send, in the order it appears, with the blocks around it. */
class Reader {
  private text = ""
  private line: unknown = null
  private lastLine: unknown = null
  private readonly ledger: Ledger
  private readonly atoms: ReadonlySet<string>
  private readonly picks: Picks

  constructor(ledger: Ledger, atoms: ReadonlySet<string>, picks: Picks) {
    this.ledger = ledger
    this.atoms = atoms
    this.picks = picks
  }

  read(field: string, root: Y.XmlFragment): Excerpt {
    const { blocks, spans, worth } = this.children(root, false)
    if (!worth) return NOTHING
    const text = this.text.trim()
    return { field, text, blocks, spans: mergedSpans(spans) }
  }

  // Inside a new block everything stays. In one that already existed, what is worth keeping stays,
  // with what is between texts of the same line.
  private children(parent: Parent, isNew: boolean): Kept {
    const kids = parent.toArray()
    const isLine = kids.some((kid) => kid instanceof Y.XmlText)
    const kept = kids.flatMap((kid) => {
      if (kid instanceof Y.XmlText) return [this.run(kid)]
      return kid instanceof Y.XmlElement ? [this.element(kid)] : []
    })
    const worth = kept.some((k) => k.worth)
    const stays = kept.filter((k) => k.worth || isNew || (isLine && worth))
    return {
      blocks: stays.flatMap((k) => k.blocks),
      spans: stays.flatMap((k) => k.spans),
      worth,
    }
  }

  private element(el: Y.XmlElement): Kept {
    const id = el._item?.id
    const isNew = id !== undefined && this.takes(id)
    this.line = el
    const inside = this.children(el, isNew)
    const block: UnmergedBlock = {
      type: el.nodeName,
      ...attrsOf(el.getAttributes()),
      ...(inside.blocks.length ? { content: inside.blocks } : {}),
    }
    return {
      blocks: isNew || inside.worth ? [block] : [],
      spans: isNew
        ? [[id.client, id.clock, id.clock + 1], ...inside.spans]
        : inside.spans,
      worth: inside.worth || (isNew && this.atoms.has(el.nodeName)),
    }
  }

  private run(text: Y.XmlText): Kept {
    const kept: Kept = { blocks: [], spans: [], worth: false }
    const marks = new Map<string, unknown>()
    for (let item = text._start; item; item = item.right) {
      if (item.deleted) continue
      const { content, id } = item
      if (content instanceof Y.ContentFormat) mark(marks, content)
      if (!(content instanceof Y.ContentString)) continue
      for (const [from, to] of piecesOf(item, this.ledger, this.picks)) {
        const piece = content.str.slice(from - id.clock, to - id.clock)
        this.say(piece)
        kept.blocks.push({ type: "text", text: piece, ...marksOf(marks) })
        kept.spans.push([id.client, from, to])
        kept.worth ||= piece.trim() !== ""
      }
    }
    return { ...kept, blocks: joined(kept.blocks) }
  }

  private takes(id: Y.ID): boolean {
    return isUnsent(this.ledger, id) && this.picks(id)
  }

  // Each block and each line break start a line.
  private say(piece: string) {
    if (this.text && this.line !== this.lastLine) this.text += "\n"
    this.text += piece
    this.lastLine = this.line
  }
}

const sameMarks = (a: UnmergedBlock, b: UnmergedBlock) =>
  JSON.stringify(a.marks) === JSON.stringify(b.marks)

function joined(texts: UnmergedBlock[]): UnmergedBlock[] {
  const out: UnmergedBlock[] = []
  for (const text of texts) {
    const last = out.at(-1)
    if (last && sameMarks(last, text))
      last.text = `${last.text ?? ""}${text.text ?? ""}`
    else out.push({ ...text })
  }
  return out
}

/** What the person wrote, is still in the doc and the room does not have: one excerpt per field. */
export const unsentIn = (
  doc: Y.Doc,
  ledger: Ledger,
  { atoms }: Reading,
  picks: Picks = () => true,
): Excerpt[] =>
  fieldsOf(doc)
    .map(([field, root]) => new Reader(ledger, atoms, picks).read(field, root))
    .filter(({ spans }) => spans.length > 0)

type Update = ReturnType<typeof Y.decodeUpdate>

const lineOf = (text: string): UnmergedBlock => ({
  type: "paragraph",
  content: [{ type: "text", text }],
})

/** Characters whose blocks are gone: each unbroken piece becomes a paragraph. */
function scattered(
  structs: Update["structs"],
  ledger: Ledger,
  picks: Picks,
): Excerpt {
  const letters = new Map<string, [client: number, clock: number, s: string]>()
  for (const s of structs) {
    if (!(s instanceof Y.Item && s.content instanceof Y.ContentString)) continue
    const { client, clock } = s.id
    for (const [from, to] of piecesOf(s, ledger, picks))
      for (let i = from; i < to; i++)
        letters.set(`${client}:${i}`, [
          client,
          i,
          s.content.str[i - clock] ?? "",
        ])
  }
  const sorted = [...letters.values()].sort(
    (a, b) => a[0] - b[0] || a[1] - b[1],
  )
  const spans: Span[] = []
  const lines: string[] = []
  for (const [client, clock, letter] of sorted) {
    const last = spans.at(-1)
    if (last?.[0] === client && last[2] === clock) {
      last[2]++
      lines.push(`${lines.pop() ?? ""}${letter}`)
    } else {
      spans.push([client, clock, clock + 1])
      lines.push(letter)
    }
  }
  const text = lines.join("\n").trim()
  return text ? { ...NOTHING, text, blocks: lines.map(lineOf), spans } : NOTHING
}

/**
 * What this change deleted and the room did not have: `named` cites what it had. Only in
 * `afterTransaction`, before Yjs throws the characters away.
 */
export function overwrittenBy(
  { deleteSet, doc }: Y.Transaction,
  ledger: Ledger,
  named: Deletes,
): Excerpt {
  const structs = [...ledger.mine]
    .filter((client) => deleteSet.clients.has(client))
    .flatMap((client) => doc.store.clients.get(client) ?? [])
  return scattered(
    structs,
    ledger,
    (id) => Y.isDeleted(deleteSet, id) && !Y.isDeleted(named, id),
  )
}

/** What is recovered from a copy's rows, besides what is still in the document. */
export interface Salvage {
  /** It was inside something another person deleted. */
  overwritten: Excerpt
  /** It depends on a row the browser did not write. */
  orphan: Excerpt
}

/**
 * When it merges the rows, Yjs drops characters silently. The ones the person deleted are cited in
 * some row, and are left out.
 */
export function salvage(
  doc: Y.Doc,
  rows: readonly Uint8Array[],
  ledger: Ledger,
): Salvage {
  const pending = doc.store.pendingStructs
  if (!pending && !hasUnsent(doc, ledger))
    return { overwritten: NOTHING, orphan: NOTHING }
  const updates = rows.map((row) => Y.decodeUpdate(row))
  const named = Y.mergeDeleteSets(updates.map(({ ds }) => ds))
  const gone = Y.createDeleteSetFromStructStore(doc.store)
  const stays = (id: Y.ID) => !Y.isDeleted(named, id)
  return {
    overwritten: scattered(
      updates.flatMap(({ structs }) => structs),
      ledger,
      (id) => stays(id) && Y.isDeleted(gone, id),
    ),
    orphan: pending
      ? scattered(Y.decodeUpdateV2(pending.update).structs, ledger, stays)
      : NOTHING,
  }
}
