// The alarm usually fires within milliseconds, but Cloudflare says it can be up to a minute late.
const LATE_MS = 1_000

/** The object's only alarm: it always keeps the earliest time anyone asked for. */
export class Alarms {
  private at: number | null = null
  /** The time of the last one that fired. */
  private rang: number | null = null
  private readonly storage: DurableObjectStorage

  constructor(storage: DurableObjectStorage) {
    this.storage = storage
  }

  async restore() {
    this.at = await this.storage.getAlarm()
  }

  /** How long ago it should have fired, in ms. Zero while it is still worth waiting. */
  get lateMs(): number {
    const late = this.at === null ? 0 : Date.now() - this.at
    return late >= LATE_MS ? late : 0
  }

  // Scheduling in the past makes the alarm fire in a loop, and one that missed its time may never
  // come.
  schedule(at: number) {
    // The scheduler cuts the fraction, and the time it reports on firing would not match the one
    // asked for.
    const next = Math.max(Math.ceil(at), Date.now() + 1)
    if (this.at !== null && !this.lateMs && this.at <= next) return
    // If it fired 1 ms early, it would reschedule for its own time, and never fire again:
    // github.com/cloudflare/workerd/issues/7915
    this.at = next === this.rang ? next + 1 : next
    void this.storage.setAlarm(this.at)
  }

  /** It fired, at the time set for it. */
  fired(at = this.at) {
    this.rang = at
    this.at = null
  }

  /** Someone deleted it from disk. */
  forget() {
    this.at = null
  }
}
