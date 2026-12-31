import * as React from "react"

import { api, Refused } from "../api/client.ts"
import type { ChaosAsk } from "../api/protocol.ts"
import { useSession } from "../state/react.ts"

export interface Provoked {
  /** Ignored while the one before is still in progress. */
  provoke: (ask: ChaosAsk) => void
  isBusy: boolean
  /** What happened the last time. */
  said: { text: string; isBad: boolean } | null
}

const SAID_MS = 8_000

export function useProvoke(): Provoked {
  const session = useSession()
  const [isBusy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState<Provoked["said"]>(null)
  React.useEffect(() => {
    if (!said) return
    const timer = setTimeout(() => setSaid(null), SAID_MS)
    return () => clearTimeout(timer)
  }, [said])
  const send = async (ask: ChaosAsk) => {
    setBusy(true)
    try {
      const { said: text, faults } = await api.chaos(ask)
      session.setFaults(faults)
      setSaid({ text, isBad: false })
    } catch (e) {
      const text = e instanceof Refused ? e.message : String(e)
      setSaid({ text, isBad: true })
    } finally {
      setBusy(false)
    }
  }
  return { isBusy, said, provoke: (ask) => void (isBusy || send(ask)) }
}
