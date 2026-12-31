import {
  CALL_STATUS,
  type CallRefusal,
  isRoom,
  type Level,
} from "@netunolabs/relay-contract"
import { need } from "./error.ts"
import type { Eventually } from "./handler.ts"
import { readObject } from "./json.ts"
import { broken } from "./refuse.ts"
import type { Relay } from "./relay.ts"

/** Who the session of a request says it is. What the app adds to it comes back in `levelOf` and `note`. */
export interface Visitor {
  /** `user:<id>` */
  person: string
  /** The name that presence shows. */
  name: string
  /** The id of the session, not its token. Without it, a `kick` of a session does not reach this connection. */
  session?: string
}

interface Door<V extends Visitor> {
  relay: Pick<Relay, "createTicket">
  /**
   * Who is asking, from the headers. Runs twice per ticket, and without a cache: the second one catches
   * someone who signed out midway.
   */
  authenticate(request: Request): Eventually<V | null>
  /**
   * What this person can do in the room. `null` if nothing, or if the room was deleted. Without `note`,
   * refuse here someone who asks too often.
   */
  levelOf(visitor: V, room: string): Eventually<Level | null>
  /**
   * The same number as on the screen. Without it, what the browser says counts, and a false one locks
   * the doc for everyone else.
   */
  editorVersion?: number
}

/** The app tells `kick` which rooms the person can be in. Works in any mode. */
interface KicksByRooms<V extends Visitor> {
  kicks: "rooms"
  /**
   * Saves that they can be in this room, before the permission is read: the list for `kick`. To
   * refuse someone who asks too often, throw a 429 `Response`.
   */
  note(visitor: V, room: string): Eventually<unknown>
  /** The time of the database that keeps the permission, in ms: the same one that gives `kick` its `at`. */
  now(): Eventually<number>
}

/** `kick` goes without the rooms, and the relay knows them: the default in `none` and `embedded`. */
interface KicksEverywhere {
  kicks: "everywhere"
  note?: undefined
  /**
   * The clock behind the `at` of `kick`. Default: the one of this machine. With two machines, the
   * difference would let in someone who was kicked.
   */
  now?(): Eventually<number>
}

/**
 * `kicks` is required because a missing `note` gives no error: someone who lost their access would
 * stay in the room.
 */
export type TicketHandlerOptions<V extends Visitor = Visitor> = Door<V> &
  (KicksByRooms<V> | KicksEverywhere)

type Refusal = "validation" | "bad_method" | CallRefusal

const refuse = (code: Refusal): Response => {
  const status = code === "validation" ? 400 : CALL_STATUS[code]
  return Response.json({ code }, { status })
}

const MAX_BYTES = 16_000

function assertWhole<V extends Visitor>(options: TicketHandlerOptions<V>) {
  const { kicks, note, now } = options
  const isKnown = kicks === "rooms" || kicks === "everywhere"
  need(
    isKnown,
    "`kicks` must be `rooms` or `everywhere`: how the app calls `kick`",
  )
  if (kicks === "everywhere")
    return need(
      !note,
      "with `kicks: everywhere`, nobody reads what `note` says",
    )
  need(
    !!note,
    "without `note`, `kick` cannot find the rooms of someone who leaves",
  )
  need(
    !!now,
    "without the `now` of the database, a `kick` may not reach the ticket",
  )
}

/**
 * Answers the request for a ticket: `POST` with `{ room, person }`, where `person` is who the tab
 * thinks signed in. The codes are the ones the client understands.
 */
export function createTicketHandler<V extends Visitor>(
  options: TicketHandlerOptions<V>,
): (request: Request) => Promise<Response> {
  assertWhole(options)
  const { relay, editorVersion } = options

  const issue = async (request: Request): Promise<Response> => {
    const { room, person } = (await readObject(request, MAX_BYTES)) ?? {}
    if (typeof person !== "string") return refuse("validation")
    const known = await options.authenticate(request)
    if (!known) return refuse("unauthenticated")
    // Before looking at the room: a `not_found` would make another person's tab delete its copy.
    if (known.person !== person) return refuse("conflict")
    if (!isRoom(room)) return refuse("validation")
    // Before reading the permission: someone who lost it between the two steps would not be kicked.
    await options.note?.(known, room)
    const iat = options.now ? await options.now() : Date.now()
    // Again, after the time: someone who signed out midway would not be kicked either.
    const visitor = await options.authenticate(request)
    if (!visitor) return refuse("unauthenticated")
    if (visitor.person !== person) return refuse("conflict")
    const level = await options.levelOf(visitor, room)
    if (!level) return refuse("not_found")
    const { name, session } = visitor
    return Response.json(
      await relay.createTicket({
        ...{ person, name, room, level, iat },
        ...(session === undefined ? {} : { session }),
        ...(editorVersion === undefined ? {} : { editorVersion }),
      }),
    )
  }

  return async (request) => {
    if (request.method !== "POST") return refuse("bad_method")
    return issue(request).catch((e) =>
      // Only the 429 is a refusal of the app: another can come from a service it uses, with a secret in the body.
      e instanceof Response && e.status === 429 ? e : broken(e),
    )
  }
}
