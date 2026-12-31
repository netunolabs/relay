/**
 * How the doc looks, with everything the room sent: a writer gets it only after its `all`. Whoever
 * owes nothing and sees another sum starts over.
 */
export interface SumFrame {
  t: "sum"
  sum: string
}

interface Run {
  insert?: unknown
  attributes?: Record<string, unknown>
}

/** What is used of a Yjs node: the contract does not import Yjs. */
interface PageNode {
  nodeName?: string
  getAttributes?(): Record<string, unknown>
  toArray?(): unknown[]
  toDelta?(): Run[]
}

// JSON has no bigint, and an attribute can hold one.
const write = (value: unknown): string =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v)) ??
  "null"

/** Writes each list and each object only once: an open mark comes back in every run. */
class Values {
  private readonly written = new Map<object, string>()

  jsonOf(value: unknown): string {
    if (typeof value !== "object" || value === null) return write(value)
    const json = this.written.get(value) ?? write(value)
    this.written.set(value, json)
    return json
  }

  /** The attributes, always in the same order: each tab got them in its own. */
  namesOf(attributes: Record<string, unknown> = {}): string {
    const entries = Object.entries(attributes)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => `[${write(name)},${this.jsonOf(value)}]`)
    return `[${entries.join()}]`
  }
}

/** Two 32-bit sums, character by character, from bryc's cyrb53: enough to notice a difference. */
class Tally {
  private a = 0xdeadbeef
  private b = 0x41c6ce57

  add(text: string) {
    let { a, b } = this
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      a = Math.imul(a ^ code, 2_654_435_761)
      b = Math.imul(b ^ code, 1_597_334_677)
    }
    this.a = a
    this.b = b
  }

  get sum(): string {
    return [this.a, this.b].map((n) => (n >>> 0).toString(36)).join(".")
  }
}

// The same text can come split in another way in each tab.
function addRuns(runs: Run[], tally: Tally, values: Values) {
  let open: string | null = null
  for (const { insert, attributes } of runs) {
    const names = values.namesOf(attributes)
    if (names !== open) tally.add(`\u0000${names}\u0000`)
    open = names
    tally.add(typeof insert === "string" ? insert : `\u0000${write(insert)}`)
  }
}

function addNode(node: PageNode, tally: Tally, values: Values) {
  const names = values.namesOf(node.getAttributes?.())
  tally.add(`\u0000<${node.nodeName ?? ""}${names}`)
  if (node.toDelta) addRuns(node.toDelta(), tally, values)
  for (const child of node.toArray?.() ?? [])
    addNode(child as PageNode, tally, values)
  tally.add("\u0000>")
}

/**
 * A digest of what each field shows: text, blocks, attributes and formatting. An empty field is
 * left out: only the tab that opened an editor on it has it.
 */
export function sumOf(roots: Iterable<readonly [string, PageNode]>): string {
  const tally = new Tally()
  const some = [...roots].filter(([, root]) => root.toArray?.().length)
  for (const [name, root] of some.sort(([a], [b]) => (a < b ? -1 : 1))) {
    tally.add(`\u0000#${name}`)
    addNode(root, tally, new Values())
  }
  return tally.sum
}
