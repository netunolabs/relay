import type { EditRefusal } from "@netunolabs/relay-contract"
import { Unfit } from "./change.ts"

/** How many neighbors Yjs can go through in one edit, or to open the page. */
export const MAX_STEPS = 5_000_000

/** How many pieces the room reads in a row in the time of one step, and how many bytes. */
export const PIECES_PER_STEP = 20
export const BYTES_PER_STEP = 100

/** Adds to what the edit cost, in steps. */
export type Work = (steps: number) => void

// Cloudflare's clock stops during the work: only counting tells how much it costs.
export class Steps {
  spent = 0
  private readonly max: number
  private readonly why: EditRefusal
  private readonly work: Work

  constructor(max: number, why: EditRefusal, work: Work) {
    this.max = max
    this.why = why
    this.work = work
  }

  spend(count: number) {
    this.spent += count
    this.work(count)
    if (this.spent > this.max) throw new Unfit(this.why)
  }
}
