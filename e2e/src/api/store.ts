import type { Block, RelayStore } from "@netunolabs/relay-server"
import type { Kept } from "@netunolabs/relay-server/memory"

export type { Kept } from "@netunolabs/relay-server/memory"

/** How much of a block the API has. */
export interface Total {
  room: string
  block: Block
  last: number
  /** The entries, counted one by one, without trusting `last`. */
  rows: number
}

/** The database of this API: what the SDK keeps, the turns already asked, and what only a test reads. */
export interface Store extends RelayStore {
  /** Reserves the id of an answer. Repeated, it was already asked for, and is not paid for again. */
  claim(turn: string): Promise<boolean>
  /** All there is of a block. For tests: the API never reads this much at once. */
  block(room: string, block: Block): Promise<Kept>
  /** What the rooms whose names start like this have. For tests, like `wipe`. */
  totals(prefix: string): Promise<Total[]>
  wipe(): Promise<void>
}
