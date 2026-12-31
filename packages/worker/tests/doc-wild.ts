import {
  block,
  collected,
  type Erased,
  forged,
  gone,
  type Id,
  lines,
  mark,
  missing,
  type Piece,
  text,
  values,
} from "./doc-forge.ts"
import { FIELD, rootsOf, Y } from "./doc-peer.ts"

/** A field that nobody opened, and where only those who build edits by hand write. */
export const STRAY = "stray"
const HUGE = [2 ** 32, 2 ** 40, 2 ** 53, 2 ** 57]
// Of a long span, only the start becomes someone's neighbor.
const MAX_UNITS = 20

/** Always the same sequence for the same seed: Tommy Ettinger's mulberry32. */
export function seeded(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

export class Dice {
  readonly next: () => number

  constructor(seed: number) {
    this.next = seeded(seed)
  }

  chance(odds: number): boolean {
    return this.next() < odds
  }

  below(count: number): number {
    return Math.floor(this.next() * count)
  }

  pick<T>(options: readonly T[]): T {
    return options[this.below(options.length)] as T
  }
}

type Kind = Y.ContentType["type"]

/**
 * The fields that have received something, always in the same order: each tab opened them in its
 * own.
 */
const usedIn = (doc: Y.Doc): [string, Y.XmlFragment][] =>
  rootsOf(doc)
    .filter(([, root]) => root._start)
    .sort(([a], [b]) => (a < b ? -1 : 1))

/** A block, a text or a whole field, with the id of each thing that has ever been in it. */
interface Spot {
  field: string
  id: Id | null
  type: Kind
  units: Id[]
}

function spotsOf(doc: Y.Doc): Spot[] {
  const spots: Spot[] = []
  const visit = (field: string, type: Kind, id: Id | null) => {
    const units: Id[] = []
    for (let o = type._start; o; o = o.right) {
      const { client, clock } = o.id
      for (let i = 0; i < Math.min(o.length, MAX_UNITS); i++)
        units.push([client, clock + i])
      if (o.content instanceof Y.ContentType)
        visit(field, o.content.type, [client, clock])
    }
    spots.push({ field, id, type, units })
  }
  for (const [field, root] of usedIn(doc)) visit(field, root, null)
  return spots
}

/** Someone who builds by hand edits that are almost right, from what is on the page. */
class Forger {
  private readonly spots: Spot[]
  private readonly all: Id[]
  private readonly own: Id[] = []
  private readonly doc: Y.Doc
  private readonly dice: Dice
  private readonly client: number
  private clock = 0

  constructor(doc: Y.Doc, dice: Dice, client: number) {
    this.doc = doc
    this.dice = dice
    this.client = client
    this.spots = spotsOf(doc)
    this.all = this.spots.flatMap((s) => s.units)
  }

  edit(): Uint8Array {
    const { dice, client } = this
    const known = Y.getState(this.doc.store, client)
    const step = dice.chance(0.8) ? 0 : dice.pick([-3, -2, -1, 1])
    const start = Math.max(0, known + step)
    this.clock = start
    const pieces = Array.from({ length: 1 + dice.below(4) }, () => this.piece())
    const only = dice.chance(0.15)
    const erased = this.erased(only ? known : Math.max(this.clock, known))
    return forged(client, start, only ? [] : pieces, erased)
  }

  private piece(): Piece {
    const { dice, client, own } = this
    if (dice.chance(0.02)) {
      own.push([client, this.clock++])
      return { ...block("p"), field: STRAY }
    }
    const mine = this.spots.filter((s) => s.id?.[0] === client)
    const spot = dice.pick(mine.length && dice.chance(0.4) ? mine : this.spots)
    const what = this.content(spot)
    const home = dice.chance(0.9) ? spot : dice.pick(this.spots)
    const last = what.key && spot.type._map.get(what.key)
    const sides =
      what.key && dice.chance(0.8)
        ? { after: last && dice.chance(0.5) ? idOf(last) : null }
        : this.sides(spot)
    for (let i = 0; i < Math.min(what.length, 4); i++)
      own.push([client, this.clock + i])
    this.clock += what.length
    return { ...what, within: home.id, field: home.field, ...sides }
  }

  private content({ type }: Spot): Piece {
    const { dice } = this
    const roll = dice.next()
    const few = 1 + dice.below(3)
    if (roll < 0.07) return gone(dice.chance(0.05) ? dice.pick(HUGE) : few)
    if (roll < 0.1) return collected(few)
    if (roll < 0.12) return missing(1)
    if (roll < 0.2) {
      const value = dice.chance(0.1) ? ["p", "q"] : [dice.pick(["u", "v"])]
      return { ...values(...value), key: dice.pick(["a", "b"]) }
    }
    if (!(type instanceof Y.XmlText))
      return dice.chance(0.5) ? block(dice.pick(["p", "h"])) : lines
    if (roll < 0.75) return text("xyz".slice(0, few))
    return mark("bold", dice.pick(["true", "null"]))
  }

  private sides({ id, units }: Spot): Pick<Piece, "after" | "before"> {
    const { dice, own, client } = this
    // Around what they wrote themselves, in their own block: like someone who undoes, and worse.
    const mine = units.filter((u) => u[0] === client)
    if (id?.[0] === client && mine.length && dice.chance(0.5))
      return {
        after: dice.chance(0.8) ? dice.pick(mine) : null,
        before: dice.chance(0.8) ? dice.pick(mine) : null,
      }
    const maybe = () => (dice.chance(0.5) ? this.anyone() : null)
    if (dice.chance(0.15)) return { after: maybe(), before: maybe() }
    // A left neighbor that on the page is to the right of the other.
    if (units.length > 1 && dice.chance(0.15)) {
      const at = dice.below(units.length - 1)
      const last = at + 1 + dice.below(units.length - at - 1)
      return { after: units[last] ?? null, before: units[at] ?? null }
    }
    const from = dice.below(units.length + 1)
    const more = dice.chance(0.6) ? 0 : dice.below(units.length - from + 1)
    let after = units[from - 1] ?? null
    let before = units[from + more] ?? null
    if (own.length && dice.chance(0.4)) {
      after = dice.pick(own)
      if (dice.chance(0.5)) before = null
    }
    if (own.length && dice.chance(0.1)) before = dice.pick(own)
    if (dice.chance(0.01)) after = [this.client, dice.pick(HUGE)]
    return { after, before }
  }

  private anyone(): Id {
    const { dice, all, doc } = this
    if (all.length && dice.chance(0.85)) return dice.pick(all)
    const client = dice.pick([...doc.store.clients.keys()])
    return [client, dice.below(Y.getState(doc.store, client) + 2)]
  }

  private erased(own: number): Erased[] {
    const { dice, client, doc } = this
    const clients = new Set([...doc.store.clients.keys(), client])
    return [...clients].flatMap((c): Erased[] => {
      if (!dice.chance(0.25)) return []
      const end = c === client ? own : Y.getState(doc.store, c)
      const ranges: [number, number][] = []
      for (let at = dice.below(end); at < end && ranges.length < 3; ) {
        const len = Math.min(end - at, 1 + dice.below(3))
        ranges.push([at, dice.chance(0.005) ? dice.pick(HUGE) : len])
        at += len + 1 + dice.below(4)
      }
      return ranges.length ? [[c, ranges]] : []
    })
  }
}

const idOf = ({ id }: Y.Item): Id => [id.client, id.clock]

export const wildEdit = (
  doc: Y.Doc,
  dice: Dice,
  clients: readonly number[],
): Uint8Array => new Forger(doc, dice, dice.pick(clients)).edit()

/** What a person does in an editor: types, deletes, formats, creates and deletes blocks. */
export function honestEdit(doc: Y.Doc, dice: Dice, field = FIELD) {
  const root = doc.getXmlFragment(field)
  const texts: Y.XmlText[] = []
  const blocks: Y.XmlFragment[] = [root]
  const visit = (parent: Y.XmlFragment) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) texts.push(child)
      else if (child instanceof Y.XmlElement) {
        blocks.push(child)
        visit(child)
      }
    }
  }
  visit(root)
  const line = texts.length ? dice.pick(texts) : null
  const parent = dice.pick(blocks)
  const roll = dice.next()
  if (line && roll < 0.45) {
    for (let i = dice.below(3); i >= 0; i--)
      line.insert(dice.below(line.length + 1), dice.pick(["a", "b", "c"]))
  } else if (line?.length && roll < 0.75) {
    const at = dice.below(line.length)
    const length = Math.min(line.length - at, 1 + dice.below(4))
    if (roll < 0.6) line.delete(at, length)
    else line.format(at, length, { bold: dice.chance(0.6) || null })
  } else if (roll < 0.88) {
    const fresh = new Y.XmlElement("paragraph")
    fresh.insert(0, [new Y.XmlText("n")])
    parent.insert(dice.below(parent.length + 1), [fresh])
  } else if (roll < 0.94) {
    if (parent instanceof Y.XmlElement)
      parent.setAttribute("a", String(dice.below(3)))
  } else if (parent.length > 1) parent.delete(dice.below(parent.length), 1)
}

/** Deletes a whole paragraph, or creates another. */
export function blockEdit(doc: Y.Doc, dice: Dice, field = FIELD) {
  const root = doc.getXmlFragment(field)
  const at = dice.below(root.length)
  if (root.length && dice.chance(0.5)) return root.delete(at, 1)
  const fresh = new Y.XmlElement("paragraph")
  fresh.insert(0, [new Y.XmlText("new")])
  root.insert(at, [fresh])
}

/** What is visible in each field. One left with nothing is like one that never existed. */
export const xmlOf = (doc: Y.Doc): string =>
  usedIn(doc)
    .filter(([, root]) => root.length)
    .map(([field, root]) => `${field}: ${root}`)
    .join("\n")

/** The order of everything, character by character, also of what was already deleted. */
export function orderOf(doc: Y.Doc): string {
  const runs: { client: number; from: number; to: number; dead: boolean }[] = []
  const out: string[] = []
  const flush = () => {
    for (const { client, from, to, dead } of runs.splice(0))
      out.push(`${client}:${from}-${to}${dead ? "x" : ""}`)
  }
  const visit = (type: Kind) => {
    for (let o = type._start; o; o = o.right) {
      const { client, clock } = o.id
      const last = runs.at(-1)
      const joins =
        last?.client === client && last.to === clock && last.dead === o.deleted
      if (last && joins) last.to += o.length
      else {
        const to = clock + o.length
        runs.push({ client, from: clock, to, dead: o.deleted })
      }
      if (!(o.content instanceof Y.ContentType)) continue
      flush()
      out.push("(")
      visit(o.content.type)
      flush()
      out.push(")")
    }
    flush()
  }
  for (const [field, root] of usedIn(doc)) {
    out.push(`${field}:`)
    visit(root)
  }
  return out.join(" ")
}

/**
 * What is still visible, character by character and value by value, without looking at the order or
 * the marks.
 */
export function aliveIn(doc: Y.Doc): string {
  const ids: string[] = []
  const visit = (field: string, type: Kind) => {
    for (const [key, item] of type._map)
      if (!item.deleted) ids.push(`${field} ${key} ${idOf(item)}`)
    for (let o = type._start; o; o = o.right) {
      if (o.deleted || o.content instanceof Y.ContentFormat) continue
      const { client, clock } = o.id
      for (let i = 0; i < o.length; i++)
        ids.push(`${field} ${client},${clock + i}`)
      if (o.content instanceof Y.ContentType) visit(field, o.content.type)
    }
  }
  for (const [field, root] of usedIn(doc)) visit(field, root)
  return ids.sort().join(" ")
}
