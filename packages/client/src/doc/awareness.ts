import { Awareness } from "y-protocols/awareness"
import type * as Y from "yjs"
import type { Peer } from "../presence.ts"
import { type Cursor, cursorOf } from "./cursor.ts"

// Above any clientID, which has 32 bits: this tab's own is in the same map.
const FIRST = 2 ** 32

type Peers = ReadonlyMap<string, Peer>

/**
 * Who is in a field of the doc, in the format editors read. Each key is a number only this tab
 * knows, not the clientID, which the room tells nobody.
 */
export class DocAwareness extends Awareness {
  private readonly field: string
  private readonly numbers = new Map<string, number>()
  private shown: Peers = new Map()
  private next = FIRST

  /** @internal */
  constructor(doc: Y.Doc, field: string) {
    super(doc)
    this.field = field
    // The heartbeat would wake the room every 15 s. Here the room tells who left.
    clearInterval(this._checkInterval)
  }

  /** @internal Where this tab's cursor is in this field, ready for the wire. */
  get cursor(): Cursor | null {
    const { cursor, user } = this.getLocalState() ?? {}
    const { field } = this
    return cursor ? cursorOf({ ...cursor, field, color: user?.color }) : null
  }

  /** @internal Shows the other connections. One that did not change is the same object. */
  show(peers: Peers, me: string | null) {
    const added: number[] = []
    const updated: number[] = []
    const removed: number[] = []
    const shown = new Map([...peers].filter(([id]) => id !== me))
    for (const [id, peer] of shown) {
      if (this.shown.get(id) === peer) continue
      const known = this.numbers.get(id)
      const number = known ?? this.next++
      this.numbers.set(id, number)
      this.put(number, peer)
      if (known === undefined) added.push(number)
      else updated.push(number)
    }
    for (const [id, number] of this.numbers) {
      if (shown.has(id)) continue
      this.numbers.delete(id)
      this.states.delete(number)
      this.meta.delete(number)
      removed.push(number)
    }
    this.shown = shown
    if (added.length + updated.length + removed.length === 0) return
    const change = { added, updated, removed }
    this.emit("change", [change, "room"])
    this.emit("update", [change, "room"])
  }

  private put(number: number, { present, kit }: Peer) {
    const clock = (this.meta.get(number)?.clock ?? 0) + 1
    const { id, name, by } = present.person
    const { field, color, ...cursor } = cursorOf(kit.cursor) ?? {}
    const who = { id, name, ...(by ? { by } : {}), ...(color ? { color } : {}) }
    // A cursor from another field would show in the wrong place here.
    const isHere = field === this.field
    this.states.set(number, { user: who, cursor: isHere ? cursor : null })
    this.meta.set(number, { clock, lastUpdated: Date.now() })
  }
}
