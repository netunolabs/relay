import { isName } from "./names.ts"

/** The doc of a room: a single Yjs document, with every field in it. */
export const DOC = "doc"
const CONVERSATION = "conversation:"
/** In the room URL: each conversation the connection already wants open goes in one of these. */
export const CONVERSATION_QUERY = "conversation"

/** A piece of the room that keeps something: it numbers and delivers its own entries. */
export type Block = typeof DOC | `${typeof CONVERSATION}${string}`

export const conversationBlock = (conversation: string): Block =>
  `${CONVERSATION}${conversation}`

/** The name of the conversation, or null if the block is the doc. */
export const conversationOf = (block: Block): string | null =>
  block === DOC ? null : block.slice(CONVERSATION.length)

export const isBlock = (v: unknown): v is Block =>
  v === DOC ||
  (typeof v === "string" &&
    v.startsWith(CONVERSATION) &&
    isName(v.slice(CONVERSATION.length)))

/** Opens a conversation on this connection. The doc opens with the binary message `open`. */
export interface OpenFrame {
  t: "open"
  block: Block
}

/** This connection wants to hear nothing more about the block. */
export interface CloseFrame {
  t: "close"
  block: Block
}

/** `not_found` (deleted) and `disabled` (this relay keeps nothing) are for good. */
export type OpenRefusal = "unavailable" | "limited" | "not_found" | "disabled"

/** The block did not open, or was deleted. The connection goes on. */
export interface ShutFrame {
  t: "shut"
  block: Block
  code: OpenRefusal
}
