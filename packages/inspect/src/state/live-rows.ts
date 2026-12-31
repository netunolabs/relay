import { type PageAsk, type Refused, refusedOf } from "../api/client.ts"
import type { Rows } from "../api/protocol.ts"
import { hasGap, join, type Numbered } from "./rows.ts"

const PAGE = 1_000

export interface LiveRowsOptions<T> {
  max: number
  page: (ask: PageAsk) => Promise<Rows<T>>
  changed: () => void
}

/** A list that grows live. It asks again for what was lost on the way. */
export class LiveRows<T extends Numbered> {
  rows: readonly T[] = []
  /** Whether the first read is done. Before it, empty does not mean that there is nothing. */
  isRead = false
  /** Why the last read failed. */
  error: Refused | null = null
  private readonly options: LiveRowsOptions<T>
  /** Changes with another `start`: an answer to an earlier request is ignored. */
  private era = 0
  private filling = false
  /** From which row to read again, if something was lost during a read or it stopped halfway. */
  private missed: number | null = null
  /** The list reached its limit, and the oldest rows were left out. */
  private isCut = false
  /** The read has not reached the rows already here. */
  private isShort = false

  constructor(options: LiveRowsOptions<T>) {
    this.options = options
  }

  /** Whether there are rows older than the first one here. */
  get hasMore(): boolean {
    return this.isCut || this.isShort
  }

  private get last(): number {
    return this.rows.at(-1)?.n ?? 0
  }

  hear(incoming: readonly T[]) {
    const { last } = this
    this.take(incoming)
    if (this.isRead && hasGap(last, incoming)) void this.fill(last)
  }

  /** Another `start` counts from zero. */
  forget() {
    this.era++
    this.rows = []
    this.isRead = false
    this.error = null
    this.isCut = false
    this.isShort = false
    this.filling = false
    this.missed = null
    this.options.changed()
  }

  /** Reads from the end back to the row already here. */
  async fill(from = this.last): Promise<void> {
    const since = Math.min(this.missed ?? from, from)
    this.missed = this.filling ? since : null
    if (this.filling) return
    this.filling = true
    const { era } = this
    const error = await this.read(since, era).then(() => null, refusedOf)
    if (era !== this.era) return
    this.filling = false
    if (error) this.missed = Math.min(this.missed ?? since, since)
    if (error !== this.error) {
      this.error = error
      this.options.changed()
    }
    if (this.missed !== null && !error) await this.fill(this.missed)
  }

  private async read(since: number, era: number) {
    const { max, page, changed } = this.options
    let before: number | undefined
    for (let read = 0; read < max; read += PAGE) {
      const ask = { max: PAGE, ...(before === undefined ? {} : { before }) }
      const { rows, hasMore } = await page(ask)
      if (era !== this.era) return
      this.isRead = true
      before = rows[0]?.n
      this.isShort = before !== undefined && hasMore && before > since + 1
      if (!hasMore) this.isCut = false
      if (rows.length) this.take(rows)
      else changed()
      if (!this.isShort) return
    }
    // It did not reach the ones already here: there are rows missing in between.
    this.rows = this.rows.filter(({ n }) => n >= (before ?? 0))
    this.isCut = true
    this.isShort = false
    changed()
  }

  private take(incoming: readonly T[]) {
    this.rows = join(this.rows, incoming, this.options.max)
    this.options.changed()
  }
}
