import {
  type CallRefusal,
  editOf,
  type Identity,
  isAgent,
  isPerson,
  isSession,
  type KickEverywhere,
  messageCallOf,
  namesOf,
  presenceOf,
} from "@netunolabs/relay-contract"
import { configOf } from "../config.ts"
import type { Env } from "../env.ts"
import { stubOf } from "../rooms.ts"
import type { Telemetry } from "../telemetry.ts"

type Body = Record<string, unknown>
type Refused = Extract<CallRefusal, "revoked" | "unavailable">

/** A call on behalf of someone, and the time the API read their permission. */
interface Signed {
  actor: string
  by?: string
  iat: number
  ttlMs?: number
}

const SIGNED = new Map<string, (body: Body) => Signed | null>([
  ["message", messageCallOf],
  ["edit", editOf],
  ["presence", presenceOf],
])

const indexOf = (env: Env) =>
  configOf(env).hasKickIndex ? env.PEOPLE : undefined

/**
 * Records in the index that someone is going to this room, or returns why they are not. Whoever
 * acts for another is also among the other's rooms.
 */
export async function enter(
  env: Env,
  telemetry: Telemetry,
  room: string,
  who: Identity,
  iat: number,
): Promise<Refused | null> {
  const index = indexOf(env)
  if (!index) return null
  const names = namesOf(who)
  // Nobody kicks the app itself, and a session is in the person's object.
  const owners = names.filter((name) => isPerson(name) || isAgent(name))
  const ask = async (name: string) =>
    await stubOf(env, index, name).enter(room, names, iat)
  try {
    const answers = await Promise.all(owners.map(ask))
    return answers.every(Boolean) ? null : "revoked"
  } catch (e) {
    telemetry.unanswered("index-failed", e)
    return "unavailable"
  }
}

/** The same, for a call the app makes on behalf of someone. */
export async function enterBy(
  env: Env,
  telemetry: Telemetry,
  room: string,
  action: string,
  body: Body,
): Promise<Refused | null> {
  // The room is what refuses an invalid request. Hiding an agent also works for a kicked one.
  const call = SIGNED.get(action)?.(body)
  if (!call || call.ttlMs === 0) return null
  const { actor: sub, by, iat } = call
  return enter(env, telemetry, room, { sub, by }, iat)
}

/**
 * Marks the kick in the object of each one and gathers the rooms to tell. `isWhole` says
 * whether all of them answered. `null` if the index is off.
 */
export async function expel(
  env: Env,
  telemetry: Telemetry,
  { who, at, person }: KickEverywhere,
): Promise<{ rooms: string[]; isWhole: boolean } | null> {
  const index = indexOf(env)
  if (!index) return null
  const owned = Map.groupBy(new Set(who), (name) =>
    isSession(name) ? (person ?? name) : name,
  )
  const answers = await Promise.allSettled(
    [...owned].map(
      async ([owner, names]) => await stubOf(env, index, owner).kick(names, at),
    ),
  )
  const lost = answers.filter((answer) => answer.status === "rejected")
  if (lost[0])
    telemetry.unanswered("index-failed", lost[0].reason, { lost: lost.length })
  const found = answers.flatMap((answer) =>
    answer.status === "fulfilled" ? answer.value : [],
  )
  return { rooms: [...new Set(found)], isWhole: !lost.length }
}
