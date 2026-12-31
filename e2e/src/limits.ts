import type { RoomLimits } from "@netunolabs/relay/config"

export type Limits = Partial<RoomLimits>

/** The limits that a deploy changes. `null` goes back to the default. */
export type LimitsChange = { [name in keyof RoomLimits]?: number | null }

/** The change, on top of what already applied. */
export const limitsWith = (change: LimitsChange, before: Limits): Limits =>
  Object.fromEntries(
    Object.entries({ ...before, ...change }).filter(([, v]) => v !== null),
  )
