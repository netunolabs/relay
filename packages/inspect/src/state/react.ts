import * as React from "react"

import type { Panel } from "../api/protocol.ts"
import type { Session, State } from "./session.ts"

export const SessionContext = React.createContext<Session | null>(null)

export function useSession(): Session {
  const session = React.useContext(SessionContext)
  if (!session) throw new Error("missing SessionContext")
  return session
}

/** A piece of the state. `select` must return the same value while nothing in it changes. */
export function useLive<T>(select: (state: State) => T): T {
  const session = useSession()
  return React.useSyncExternalStore(session.subscribe, () =>
    select(session.state),
  )
}

/** Whether this is production: only metadata of the last 24 h, from what Cloudflare keeps. */
export const useIsCloud = (): boolean =>
  useLive(({ status }) => status?.place === "cloud")

/** Whether the source has this panel: the cloud leaves some out. */
export const useHas = (panel: Panel): boolean =>
  useLive(({ status }) => status?.panels.includes(panel) ?? false)
