import type { Relay } from "@netunolabs/relay-server"
import { type Levels, permit } from "./access.ts"

export interface AgentPost {
  room: string
  conversation: string
  agent: string
  /** Who asked: the agent may only do what this person may do. */
  by: string
  text: string
  /** Other agents, so that they answer this one. */
  to?: string[]
  /** Repeated, it is the same message, and enters only once. */
  id?: string
}

/** An agent speaks first. Throws `Denied` without permission, and `RelayError` when refused. */
export async function postAsAgent(
  { access, relay }: { access: Levels; relay: Relay },
  { room, conversation, agent, by, text, to = [], id }: AgentPost,
) {
  const iat = await permit(access, room, agent, by)
  const message = { actor: agent, by, iat, text, to, ...(id ? { id } : {}) }
  return relay.room(room).conversation(conversation).post(message)
}
