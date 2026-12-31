import * as React from "react"

import { type Refused, refusedOf } from "../api/client.ts"

export interface Asked<T> {
  data: T | null
  error: Refused | null
  isLoading: boolean
  /** When what is in `data` arrived, in ms. */
  at: number | null
  again: () => void
}

interface Kept<T> {
  key: string
  data: T | null
  error: Refused | null
  at: number | null
}

/** Asks once per `key`, and again only on `again`. Without a `key` it asks nothing. A failed read keeps the last data. */
export function useAsk<T>(
  key: string | null,
  ask: (signal: AbortSignal) => Promise<T>,
  /** When it changes, asks again and keeps showing what it already has. */
  version = "",
): Asked<T> {
  const [kept, setKept] = React.useState<Kept<T> | null>(null)
  const [turn, setTurn] = React.useState(0)
  const [busy, setBusy] = React.useState<string | null>(null)
  const latest = React.useRef(ask)
  latest.current = ask

  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` and `version` ask to read again.
  React.useEffect(() => {
    if (key === null) return
    const abort = new AbortController()
    const done = (change: React.SetStateAction<Kept<T> | null>) => {
      if (abort.signal.aborted) return
      setKept(change)
      setBusy(null)
    }
    setBusy(key)
    latest.current(abort.signal).then(
      (data) => done({ key, data, error: null, at: Date.now() }),
      (e: unknown) =>
        done((now) => ({
          ...(now?.key === key ? now : { key, data: null, at: null }),
          error: refusedOf(e),
        })),
    )
    return () => abort.abort()
  }, [key, turn, version])

  const again = React.useCallback(() => setTurn((now) => now + 1), [])
  const isKnown = kept !== null && kept.key === key
  return {
    data: isKnown ? kept.data : null,
    error: isKnown ? kept.error : null,
    at: isKnown ? kept.at : null,
    isLoading: key !== null && (busy === key || !isKnown),
    again,
  }
}
