import * as Y from "yjs"
import { type List, walk } from "./place.ts"
import { MAX_STEPS, PIECES_PER_STEP, type Steps, type Work } from "./steps.ts"

function lengthOf({ _start, _map }: List): number {
  let length = 0
  for (let o = _start; o; o = o.right) length++
  for (const last of _map.values())
    for (let o: Y.Item | null = last; o; o = o.left) length++
  return length
}

/**
 * The lists where someone already entered ahead of others. Only in these does Yjs take time to open
 * the page, because it reads everything in another order.
 */
export class Crowd {
  /** How many steps it can cost to open the page. */
  private risk = 0
  /** The new pieces that are in a list nobody knows yet. */
  loose = 0
  private readonly lists = new Set<unknown>()
  private readonly added = new Map<unknown, number>()

  pass(item: Y.Item, store: Y.Doc["store"], steps: Steps) {
    if (item.parent && walk(item, store, steps)) this.lists.add(item.parent)
  }

  /** One more piece in this list, new or split from another. */
  add({ parent }: Y.Item) {
    this.added.set(parent, (this.added.get(parent) ?? 0) + 1)
  }

  /** What came in so far cost this much to open. */
  settle(steps: number) {
    this.risk = steps
    this.added.clear()
  }

  /** Whether what came in since then may have made opening too expensive. */
  isRisky(work: Work): boolean {
    let more = 0
    for (const [list, count] of this.added) {
      if (!this.lists.has(list) || !(list instanceof Y.AbstractType)) continue
      const length = lengthOf(list)
      work(length / PIECES_PER_STEP)
      more += 2 * (count + this.loose) * length
    }
    this.settle(this.risk + more)
    return more > 0 && this.risk > 2 * MAX_STEPS
  }
}
