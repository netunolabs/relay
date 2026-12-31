import type { CloseCode, Level, OpenRefusal } from "@netunolabs/relay-contract"
import type { PostProblem } from "./outbox.ts"

/** Why writing is not possible: the person is read-only, or this editor is too old for the doc. */
export type ReadonlyReason = "permission" | "editor"

export type ClosedReason =
  /** What your API answered to the ticket request. */
  | "not_found"
  | "unauthenticated"
  | "conflict"
  /** What the room does not accept from this tab. `outdated`: ask the person to reload the page. */
  | "bad_message"
  | "forbidden"
  | "too_big"
  | "outdated"
  /** This relay keeps no docs. */
  | "disabled"
  /** The doc does not accept this copy, and starting over did not fix it. */
  | "stuck"
  /** The person signed out. Only another client opens anything. */
  | "signed_out"

export type RoomStatus =
  | { phase: "connecting" }
  | { phase: "live" }
  | { phase: "readonly"; reason: ReadonlyReason }
  | {
      /** It dropped, and comes back by itself. */
      phase: "offline"
      since: number
      /** Why the relay closed it, if the relay did. */
      code: CloseCode | null
      /** True for the first 3 s: most drops end before that, and need no warning. */
      isBrief: boolean
    }
  /**
   * It stopped for good: only the client's `retry` brings it back, or someone arriving in the empty
   * room.
   */
  | { phase: "closed"; reason: ClosedReason }

export type SaveStatus =
  /** The room saved everything. */
  | "saved"
  /** On its way to the room, or not saved there yet. Offline, on its way to this browser's disk. */
  | "saving"
  /** Offline, kept in this browser. */
  | "local"
  /** Only in this tab: warn before closing. */
  | "unsaved"

const WORST: SaveStatus[] = ["unsaved", "local", "saving", "saved"]

/** The worst of them all: a single indicator for the whole screen. */
export const worstOf = (all: Iterable<SaveStatus>): SaveStatus => {
  const some = new Set(all)
  return WORST.find((status) => some.has(status)) ?? "saved"
}

/** Whether a block will never open: asking again would end the same way. */
export const isFinal = (
  code: OpenRefusal | ClosedReason,
): code is "not_found" | "disabled" =>
  code === "not_found" || code === "disabled"

export const enteredAs = (level: Level): RoomStatus =>
  level === "write"
    ? { phase: "live" }
    : { phase: "readonly", reason: "permission" }

/** Something that went wrong, worth telling on the screen. */
export type RelayIssue =
  /** The room stopped for good. */
  | { source: "room"; code: ClosedReason }
  /** The block did not open, or was deleted. `not_found` and `disabled` are final. */
  | { source: "conversation"; conversation: string; code: OpenRefusal }
  | { source: "doc"; code: OpenRefusal }
  /**
   * A message the room refused, or too old to try again. `unsent`: it stayed in this closed
   * conversation, waiting for the person to send it.
   */
  | {
      source: "message"
      conversation: string
      /** The message's id or, in a refused `askAgain`, the answer's. */
      id: string
      code: PostProblem | "expired" | "unsent"
    }
  /** This field cannot be edited here. The detail is for the log. */
  | {
      source: "field"
      field: string
      code: "limited" | "invalid_content"
      detail?: unknown
    }
  /** Something the person wrote could not enter the doc, and was set aside. */
  | { source: "unmerged"; field: string | null; code: string }
  | { source: "presence"; code: "too_big" }
  /** `malformed`: the list of names is empty, too long, or has an invalid name. */
  | { source: "event"; code: "too_big" | "malformed" }
