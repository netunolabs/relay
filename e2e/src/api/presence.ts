import type { Relay, ShownAgent } from "@netunolabs/relay-server"
import { Denied, type Levels } from "./access.ts"

export interface AgentShown
  extends Pick<ShownAgent, "name" | "by" | "ttlMs" | "presence" | "typing"> {
  room: string
  agent: string
}

interface Desk {
  access: Levels
  relay: Relay
}

/**
 * An agent shows up in a room, reading or writing. Each renewal reads the levels again. Without
 * any, throws `Denied`.
 */
export async function showAgent(
  { access, relay }: Desk,
  { room, agent, by, ...shown }: AgentShown,
) {
  // An app notes `by` and the room first, so that a kick finds the agent. Here, `allow` already
  // gets the room.
  const iat = await access.now()
  const levels = await Promise.all(
    [agent, by].map((who) => access.levelOf(who, room)),
  )
  if (levels.includes(null)) throw new Denied(`${agent} for ${by}`)
  const level = levels.includes("read") ? "read" : "write"
  await relay.room(room).showAgent({ ...shown, actor: agent, by, iat, level })
}

/** The work is done: do not wait for the deadline, even if the agent has lost its access. */
export async function hideAgent(
  { access, relay }: Desk,
  { room, agent, by }: Pick<AgentShown, "room" | "agent" | "by">,
) {
  const iat = await access.now()
  await relay.room(room).hideAgent({ actor: agent, by, iat })
}
