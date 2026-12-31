import type { Block } from "./blocks.ts"

/** `full`: the doc is full. `day`: the room reached its daily limit. */
export type Blocked = "full" | "day"

/** Why an edit did not get in. */
export type EditRefusal =
  | Blocked
  /** The room lacks something that comes before it. */
  | "gap"
  | "too_big"
  /** It is not something that a doc holds. */
  | "shape"
  /** The clientID belongs to someone else. */
  | "conflict"
  /** Too many new clientIDs in one day. */
  | "clients"

/**
 * Why a message did not get in. `busy`: too many calls are already waiting for the agents.
 * `conflict`: the id already belongs to a message from another actor.
 */
export type PostRefusal = "too_big" | "busy" | "day" | "conflict"

/** Something did not get in, and the connection goes on. */
export type RefusedFrame =
  /** The message with this id. */
  | { t: "refused"; block: Block; id: string; code: PostRefusal }
  /** Edit `n`. The room ignores the next ones until the doc is opened again: they build on it. */
  | { t: "refused"; block: Block; n: number; code: EditRefusal }
  /** Only this field did not start: there are already too many. */
  | { t: "refused"; block: Block; field: string; code: "limited" }

/** Why the relay refused a call from the API, and the status of each reason. */
export const CALL_STATUS = {
  bad_request: 400,
  malformed: 400,
  unauthenticated: 401,
  /** The permission was read too long ago: read it again. */
  expired: 403,
  /** The person or agent that asks was kicked after the permission was read. */
  revoked: 403,
  not_found: 404,
  bad_method: 405,
  gap: 409,
  conflict: 409,
  /** This is off in the config of this relay. */
  disabled: 409,
  /** A newer editor already wrote to this doc. */
  outdated: 409,
  shape: 413,
  too_big: 413,
  full: 413,
  day: 413,
  busy: 429,
  clients: 429,
  limited: 429,
  /** The caller speaks a protocol version that is not served here. */
  unsupported: 426,
  /** The config of this relay lacks something, or has an invalid value. */
  misconfigured: 500,
  /** On a `kick`: the body says which rooms were missed. */
  incomplete: 502,
  unavailable: 503,
} as const

export type CallRefusal = keyof typeof CALL_STATUS
