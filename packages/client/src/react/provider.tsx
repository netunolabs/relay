import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react"
import { RelayClient } from "../client.ts"
import {
  personOf,
  type RelayClientOptions,
  type RoomOptions,
  type TicketSource,
} from "../options.ts"
import { RelayContext, RoomContext, useRelayClient } from "./context.ts"

export interface RelayProviderProps extends RelayClientOptions {
  children: ReactNode
}

/** Who is in this tab. Another person closes every room at once. */
export function RelayProvider({ children, ...options }: RelayProviderProps) {
  const { ticket, graceMs } = options
  const person = personOf(options)
  const latest = useRef({ ticket, graceMs })
  useLayoutEffect(() => {
    latest.current = { ticket, graceMs }
  })

  const [turn, renew] = useReducer((n: number) => n + 1, 0)
  const client = useMemo(() => {
    void turn
    const { graceMs } = latest.current
    const ticket: TicketSource = (ask) => latest.current.ticket(ask)
    return new RelayClient({ person, ticket, graceMs }, renew)
  }, [person, turn])

  const open = useRef(client)
  useEffect(() => {
    // Only when another client takes its place: on leaving the screen each room closes after its
    // wait, or strict mode would spend two tickets.
    if (open.current !== client) open.current.close()
    open.current = client
  }, [client])

  return <RelayContext value={client}>{children}</RelayContext>
}

export interface RelayRoomProps extends RoomOptions {
  /** The name of the room, free: `wiki:acme:42`. */
  id: string
  /** The editor's version. Raise it when the editor learns a new block or attribute. */
  editorVersion?: number
  /** The blocks worth keeping as unmerged text even when empty, like an image. */
  atoms?: readonly string[]
  children: ReactNode
}

const NONE: readonly string[] = []

/** Keeps the room open, with a single connection for everything used from it in here. */
export function RelayRoom({
  id,
  initialPresence,
  editorVersion = 0,
  atoms = NONE,
  children,
}: RelayRoomProps) {
  const handle = useRelayClient().room(id, { initialPresence })
  useEffect(() => handle.subscribe(() => {}), [handle])
  const names = atoms.join()
  const value = useMemo(
    () => ({ handle, editorVersion, atoms: names ? names.split(",") : NONE }),
    [handle, editorVersion, names],
  )
  return <RoomContext value={value}>{children}</RoomContext>
}
