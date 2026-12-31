/** Who writes, and when the app checked that they could. */
export interface Permit {
  /** `user:<id>`, or `agent:<id>` with `by`. On a message, also `system:<id>`. */
  actor: string
  /** The person the agent acts for, or on whose behalf the app calls one. */
  by?: string
  /** The database time, taken before the permission is read: whoever loses it midway does not write. */
  iat: number
}

/** How a write ended up in the log of the block. */
export interface Written {
  seq: number
  /** It was already there: this call repeats another one. */
  repeated?: true
}
