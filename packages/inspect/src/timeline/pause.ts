import * as React from "react"

import { useLive } from "../state/react.ts"
import type { Numbered } from "../state/rows.ts"

export interface Paused<T> {
  /** What the list shows: during a pause, what was there when it began. */
  rows: readonly T[]
  isPaused: boolean
  toggle: () => void
}

interface Held<T> {
  rows: readonly T[]
  /** When the `start` that these rows come from started. */
  at: number | undefined
}

/** Holds the list as it is, while what arrives is still kept. Another `start` lets it go. */
export function usePause<T extends Numbered>(live: readonly T[]): Paused<T> {
  const at = useLive(({ status }) => status?.at)
  const [held, setHeld] = React.useState<Held<T> | null>(null)
  const isPaused = held !== null && held.at === at
  return {
    rows: isPaused ? held.rows : live,
    isPaused,
    toggle: () => setHeld(isPaused ? null : { rows: live, at }),
  }
}
