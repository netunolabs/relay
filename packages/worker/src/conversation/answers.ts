import type { TurnFrame } from "@netunolabs/relay-contract"
import type { Answer } from "./answer.ts"

const SAVE_MS = 1_000

export interface AnswersHost {
  show(set: TurnFrame["set"], except?: WebSocket): void
  /** Returns whether it was saved. */
  save(answer: Answer): boolean
}

/**
 * The answers in progress. What the agents say reaches everyone in frames, and the disk from
 * time to time: that is what is left if the room crashes.
 */
export class Answers {
  private readonly all = new Map<string, Answer>()
  private showing: ReturnType<typeof setTimeout> | null = null
  private saving: ReturnType<typeof setTimeout> | null = null
  private readonly host: AnswersHost
  private readonly everyMs: number

  constructor(host: AnswersHost, everyMs: number) {
    this.host = host
    this.everyMs = everyMs
  }

  get size(): number {
    return this.all.size
  }

  /** The person each one acts for. */
  get people(): string[] {
    return this.list().map(({ turn }) => turn.by)
  }

  get(id: string): Answer | undefined {
    return this.all.get(id)
  }

  isAnswering(agent: string): boolean {
    return this.list().some(({ turn }) => turn.agent === agent)
  }

  list(): Answer[] {
    return [...this.all.values()]
  }

  /** The ones that fit in `max` characters. The others arrive whole, when they end. */
  within(max: number): Answer[] {
    let left = max
    return this.list().filter(({ chars }) => {
      if (chars > left) return false
      left -= chars
      return true
    })
  }

  add(answer: Answer) {
    this.all.set(answer.turn.id, answer)
  }

  remove(id: string) {
    this.all.delete(id)
  }

  /** An agent said something. Each timer only runs while there is something to carry. */
  changed() {
    this.showing ??= setTimeout(() => this.show(), this.everyMs)
    this.saveSoon()
  }

  private saveSoon() {
    this.saving ??= setTimeout(() => this.save(), SAVE_MS)
  }

  show(except?: WebSocket) {
    if (this.showing) clearTimeout(this.showing)
    this.showing = null
    const set = this.list().flatMap((a) => a.next())
    if (set.length) this.host.show(set, except)
  }

  save() {
    if (this.saving) clearTimeout(this.saving)
    this.saving = null
    for (const answer of this.list())
      if (answer.unsaved) answer.unsaved = !this.host.save(answer)
    // An agent in a pause would not call this again for what the database did not save.
    if (this.list().some(({ unsaved }) => unsaved)) this.saveSoon()
  }

  /** Drops all of them, without saving how they ended. */
  clear() {
    const all = this.list()
    this.all.clear()
    for (const { cut } of all) cut.abort()
  }
}
