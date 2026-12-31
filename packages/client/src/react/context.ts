import { createContext, useContext } from "react"
import type { RelayClient } from "../client.ts"
import type { Room } from "../room.ts"
import type { Handle } from "../store.ts"

export const RelayContext = createContext<RelayClient | null>(null)

export interface RoomValue {
  handle: Handle<Room>
  /** For the room doc. They count the first time this tab opens it. */
  editorVersion: number
  atoms: readonly string[]
}

export const RoomContext = createContext<RoomValue | null>(null)

/** The client of the nearest `RelayProvider`. */
export function useRelayClient(): RelayClient {
  const client = useContext(RelayContext)
  if (!client)
    throw new Error("a RelayProvider is missing above this component")
  return client
}

export function useRoomValue(): RoomValue {
  const value = useContext(RoomContext)
  if (!value) throw new Error("a RelayRoom is missing above this component")
  return value
}

/** The room of the nearest `RelayRoom`. Act on it: `room.share`, `room.broadcast`. */
export const useRoom = (): Room => useRoomValue().handle.it
