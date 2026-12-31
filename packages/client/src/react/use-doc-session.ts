import { type DocSession, docIn } from "../doc/session.ts"
import type { Handle } from "../store.ts"
import { useRoomValue } from "./context.ts"

/** The room doc, open while a component uses it. */
export function useDocSession(): Handle<DocSession> {
  const { handle, editorVersion, atoms } = useRoomValue()
  return docIn(handle.it, { editorVersion, atoms })
}
