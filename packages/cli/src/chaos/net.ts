import { setTimeout as sleep } from "node:timers/promises"
import type { LineTarget } from "../inspect/protocol.ts"
import type { Delay, Line, Lines } from "../local/lines.ts"

/** The longest the silence can last: a busy room takes longer than this to sleep. */
const QUIET_MS = 500
/** What had already passed the door reaches the room before this. */
const SETTLE_MS = 20

/** What happens to the connections of a target while the rule holds. */
export type Effect =
  | { is: "cut" }
  | { is: "freeze" }
  | { is: "slow"; delay: Delay }

interface Rule {
  target: LineTarget
  effect: Effect
}

const isAimed = (
  { line, room, person }: LineTarget,
  { id, room: at, person: who }: Pick<Line, "id" | "room" | "person">,
): boolean =>
  (line === undefined || line === id) &&
  (room === undefined || room === at) &&
  (person === undefined || person === who)

/** The network faults. A rule applies to the connections already open and to the ones that arrive. */
export class Net {
  private readonly rules = new Set<Rule>()
  private readonly lines: Lines

  constructor(lines: Lines) {
    this.lines = lines
    lines.opened((line) => this.settle(line))
  }

  aimed(target: LineTarget): Line[] {
    return this.lines.all.filter((line) => isAimed(target, line))
  }

  /** Cuts the connections open now. Returns how many dropped. */
  cut(target: LineTarget): number {
    const some = this.aimed(target)
    for (const line of some) line.cut()
    return some.length
  }

  /** Turns a rule on. Returns how to turn it off. */
  add(target: LineTarget, effect: Effect): () => void {
    const rule = { target, effect }
    this.rules.add(rule)
    for (const line of this.lines.all) this.settle(line)
    return () => {
      this.rules.delete(rule)
      for (const line of this.lines.all) this.settle(line)
    }
  }

  /**
   * Does something with the target's frames held. A frame that arrives while the room leaves
   * memory, or while its disk changes, makes it fail or crashes `workerd`.
   */
  async quiet<T>(target: LineTarget, work: () => Promise<T>): Promise<T> {
    const letIn = this.add(target, { is: "freeze" })
    const late = setTimeout(letIn, QUIET_MS)
    try {
      await sleep(SETTLE_MS)
      return await work()
    } finally {
      clearTimeout(late)
      letIn()
    }
  }

  /** Puts a connection in the state that the current rules ask for. */
  private settle(line: Line) {
    let isFrozen = false
    let delay: Delay | null = null
    for (const { target, effect } of this.rules) {
      if (!isAimed(target, line)) continue
      if (effect.is === "cut") return line.cut()
      if (effect.is === "freeze") isFrozen = true
      else delay = effect.delay
    }
    if (line.isFrozen !== isFrozen) line.freeze(isFrozen)
    if (line.delay !== delay) line.slow(delay)
  }
}
