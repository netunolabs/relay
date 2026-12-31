const MAX = 3
const WITHIN_MS = 10_000
const HEALED_WITHIN_MS = 10 * 60_000

const recent = (times: number[], ms: number) =>
  times.filter((at) => at > Date.now() - ms)

/** The restarts of an open doc, from one document to the next. */
export class Restarts {
  private times: number[] = []
  private healed: number[] = []
  /** Only the first warning goes to the console. */
  private gaveUp = false

  /** A reason that comes back right after starting over does not pass by itself. */
  get isStuck(): boolean {
    return this.times.length > MAX
  }

  count() {
    this.times = [...recent(this.times, WITHIN_MS), Date.now()]
  }

  /**
   * Says whether starting over is worth it. Not if the doc just came whole from the room, or if
   * this keeps happening: a few minutes later, it is worth trying again.
   */
  heals(isSame: boolean, cameAt: number): boolean {
    if (isSame) return false
    this.healed = recent(this.healed, HEALED_WITHIN_MS)
    const isUseless = recent([cameAt], HEALED_WITHIN_MS).length > 0
    if (isUseless || this.healed.length >= MAX) return this.giveUp()
    this.healed.push(Date.now())
    return true
  }

  private giveUp(): false {
    if (!this.gaveUp) console.error("relay: this tab cannot show the room doc")
    this.gaveUp = true
    return false
  }
}
