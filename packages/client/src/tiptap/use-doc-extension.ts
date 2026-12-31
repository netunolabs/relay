import { fieldOf } from "@netunolabs/relay-contract"
import type { Extension } from "@tiptap/core"
import { useEffect, useState } from "react"
import { colorOf } from "../color.ts"
import { useRoom } from "../react/context.ts"
import { useDocSession } from "../react/use-doc-session.ts"
import { State } from "../store.ts"
import type { Target } from "./editor-link.ts"
import { relayExtension } from "./extension.ts"

// Here, not next to the commands: only what this entry declares reaches whoever installs the
// package.
declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    relay: {
      /** Undoes only what this person did in this field. */
      undo: () => ReturnType
      redo: () => ReturnType
    }
  }
}

export interface DocExtensionOptions {
  /** The schema name of the block an empty field starts with. */
  seed?: string
  /** This person's cursor color, `#rrggbb`. Default: one that is always the same. */
  color?: string
}

/**
 * Ties a Tiptap editor to a field of the room doc: each editor on the screen has its own. The
 * extension never changes, so another document keeps the editor.
 */
export function useDocExtension(
  field = "default",
  { seed = "paragraph", color: chosen }: DocExtensionOptions = {},
): Extension {
  if (!fieldOf({ field, seed }))
    throw new Error(
      `the field "${field}" or the block "${seed}" is not a valid name`,
    )
  const room = useRoom()
  const session = useDocSession()
  const color = colorOf(room.client.person, chosen)
  const [{ target, extension }] = useState(() => {
    const target = new State<Target>({ room, session, field, seed, color })
    return { target, extension: relayExtension(target) }
  })
  useEffect(
    () => target.set({ room, session, field, seed, color }),
    [target, room, session, field, seed, color],
  )
  return extension
}
