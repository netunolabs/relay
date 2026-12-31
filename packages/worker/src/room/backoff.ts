const RESTED = "[0,0]"

/** A wait that grows. It goes to disk: sleep would reset the count. */
export class Backoff {
  static readonly RESTED = RESTED
  attempts = 0
  at = 0
  private readonly max: number

  constructor(max: number) {
    this.max = max
  }

  load(saved: string) {
    ;[this.attempts, this.at] = JSON.parse(saved) as [number, number]
  }

  /** One more failure. Returns what to keep. */
  fail(): string {
    this.attempts++
    const wait = Math.min(this.max, 1_000 * 2 ** Math.min(this.attempts, 12))
    this.at = Date.now() + wait * (0.5 + Math.random() / 2)
    return JSON.stringify([this.attempts, this.at])
  }

  clear() {
    this.attempts = 0
    this.at = 0
  }
}
