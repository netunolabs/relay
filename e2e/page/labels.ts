import type {
  ClosedReason,
  OutgoingPost,
  ReadonlyReason,
  RelayIssue,
  RoomStatus,
  SaveStatus,
} from "@netunolabs/relay-client"
import type { UnmergedReason } from "@netunolabs/relay-client/doc"

const CLOSED: Record<ClosedReason, string> = {
  not_found: "You have no access to this room",
  unauthenticated: "Your session ended",
  conflict: "Another person signed in to this browser",
  outdated: "There is a new version. Reload the page",
  bad_message: "The room did not understand this tab. Reload the page",
  forbidden: "You cannot do this in this room",
  too_big: "Something was too big for the room. Reload the page",
  disabled: "This relay keeps no docs",
  stuck: "This tab cannot enter any more. Reload the page",
  signed_out: "You signed out",
}

const READONLY: Record<ReadonlyReason, string> = {
  permission: "Read-only",
  editor: "This editor is old. Reload the page to write",
}

export function statusLabel(status: RoomStatus): string {
  switch (status.phase) {
    case "connecting":
      return "Entering…"
    case "live":
      return "Connected"
    case "offline":
      return "No connection. Trying to reconnect…"
    case "readonly":
      return READONLY[status.reason]
    case "closed":
      return CLOSED[status.reason]
  }
}

export const SAVE: Record<SaveStatus, string> = {
  saved: "Saved",
  saving: "Saving…",
  local: "Kept in this browser",
  unsaved: "Not saved yet: do not close this tab",
}

export const BLOCKED = {
  full: "This doc is full. Delete something to write again.",
  day: "This room reached its daily limit. You can only delete until tomorrow.",
} as const

export const UNMERGED: Record<UnmergedReason, string> = {
  full: "it did not fit in the doc",
  day: "the room reached its daily limit",
  too_big: "it was too big to go at once",
  gap: "it depended on something that the doc lost",
  shape: "it had something that the doc does not keep",
  conflict: "the room did not accept this tab",
  clients: "this person opened too many tabs today",
  malformed: "the room could not read what came from this tab",
  permission: "you became read-only",
  editor: "this editor became too old for the doc",
  access: "the doc is no longer open to you",
  overwritten: "someone deleted the block it was in",
  rebuilt: "the doc was rebuilt",
  broken_copy: "the browser did not keep the copy",
}

const REFUSED: Record<NonNullable<OutgoingPost["code"]>, string> = {
  too_big: "Too big",
  busy: "The queue of the agents is full",
  day: "The room reached its daily limit",
  malformed: "The room did not understand it",
  conflict: "This message already belongs to another person",
}

export function outgoingLabel({ state, code, isKept }: OutgoingPost): string {
  if (state === "sending") return "Sending…"
  if (state === "unsent")
    return isKept ? "Not sent" : "Not sent: do not close this tab"
  return code ? REFUSED[code] : "Refused"
}

/** The message is already in the conversation, and these agents are still answering another one. */
export const waitingLabel = (agents: string[]) =>
  `Waiting for ${agents.join(" and ")}`

const REASONS: Record<string, string> = {
  cut: "the answer was cut",
  quiet: "the agent stopped answering",
  too_long: "it took too long",
  too_big: "it got too big",
  revoked: "someone lost access",
  restart: "the room restarted",
  disabled: "this relay calls no agents",
}

/** Why an answer did not finish. A reason that the API made up shows as it came. */
export const reasonLabel = (reason = "") => REASONS[reason] ?? reason

/** Why a conversation will not open. For any other reason, the client keeps trying. */
export const CONVERSATION_OVER: Record<string, string> = {
  not_found: "This conversation was deleted",
  disabled: "This relay keeps no conversations",
}

const DOC_OVER: Record<string, string> = {
  not_found: "The doc was deleted",
  disabled: CLOSED.disabled,
}

/** What went wrong, for the person on the page. What already shows in its own place is not repeated. */
export function issueLabel(issue: RelayIssue): string | null {
  switch (issue.source) {
    case "field":
      return issue.code === "limited"
        ? "This doc already has too many fields"
        : "This doc has a block that this editor does not know. It is hidden, and still there."
    case "conversation":
      return (
        CONVERSATION_OVER[issue.code] ??
        "A conversation did not open. Trying again…"
      )
    case "doc":
      return DOC_OVER[issue.code] ?? "The doc did not open. Trying again…"
    case "message":
      // A refused message already shows the reason in its place. An answer that was asked for does not.
      if (!issue.id.startsWith("turn.")) return null
      return issue.code === "day" ? REFUSED.day : REFUSED.busy
    case "event":
    case "presence":
      return "The event was too big"
    default:
      return null
  }
}
