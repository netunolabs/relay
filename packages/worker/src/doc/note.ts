import type { Badge } from "../room/door.ts"
import type { Lack } from "./page.ts"

/** What the doc remembers about a connection. It goes in the badge, which survives sleep. */
export interface Note {
  open: boolean
  editor: number
  /** It already got the whole doc once. */
  answered: boolean
  /** The room asked for what it has, and that has not come yet. */
  asked: boolean
  /** One of its edits did not go in, and the next ones would count on it. */
  refused: boolean
  /** It sent or saw something that is only in the room's memory, and that sleep erases. */
  owed: boolean
  /** What was left out of what it has, for counting on characters the room lost. */
  lacks: { what: Lack; since: number } | null
}

const CLOSED: Note = {
  open: false,
  editor: 0,
  answered: false,
  asked: false,
  refused: false,
  owed: false,
  lacks: null,
}

export const noteOf = ({ doc }: Pick<Badge, "doc">): Note => doc ?? CLOSED
