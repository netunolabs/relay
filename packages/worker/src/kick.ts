import type { Kick, KickEverywhere } from "@netunolabs/relay-contract"
import type { Env } from "./env.ts"
import { expel } from "./people/people.ts"
import { refusal } from "./room/refusal.ts"
import { act } from "./rooms.ts"
import { Telemetry } from "./telemetry.ts"

const KICKS_AT_ONCE = 50
// Here the caller does not know how many rooms there are. More than this would pass its deadline,
// or the 1,000 objects one request can call on the free plan.
const MAX_FOUND = 200

/** Kicks from the first `most` rooms, and returns the others as missed. */
export async function kickAll(
  env: Env,
  { who, rooms, at }: Kick,
  most = rooms.length,
): Promise<Response> {
  const body = JSON.stringify({ who, at })
  const failed = rooms.slice(most)
  let closed = 0
  const kickOne = async (room: string) => {
    try {
      const res = await act(env, room, "kick", body)
      if (!res.ok) throw new Error(`status ${res.status}`)
      const answer = (await res.json()) as { closed: number }
      closed += answer.closed
    } catch (e) {
      const telemetry = new Telemetry(env, () => room)
      telemetry.unanswered("kick-failed", e)
      failed.push(room)
    }
  }
  const asked = rooms.slice(0, most)
  for (let i = 0; i < asked.length; i += KICKS_AT_ONCE)
    await Promise.all(asked.slice(i, i + KICKS_AT_ONCE).map(kickOne))
  // A 200 only when every room was told: the caller repeats only the missed ones, and repeating
  // does not kick again.
  return failed.length
    ? refusal("incomplete", { failed })
    : Response.json({ rooms: rooms.length, closed })
}

/** Kicks each one from every room they entered. */
export async function kickEverywhere(
  env: Env,
  telemetry: Telemetry,
  kick: KickEverywhere,
): Promise<Response> {
  const found = await expel(env, telemetry, kick)
  if (!found) return refusal("disabled")
  const { who, at } = kick
  const answer = await kickAll(env, { who, rooms: found.rooms, at }, MAX_FOUND)
  // Whoever could be found leaves now. For the ones missed, the whole call is repeated.
  return found.isWhole ? answer : refusal("unavailable")
}
