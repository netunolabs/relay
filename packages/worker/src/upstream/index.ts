import { configOf } from "../config.ts"
import type { Env } from "../env.ts"
import { modeOf, stubOf } from "../rooms.ts"
import { Kept } from "./kept.ts"
import { Remote } from "./remote.ts"
import { NOWHERE, type Upstream } from "./upstream.ts"

export { NOWHERE, type Upstream, UpstreamError } from "./upstream.ts"

/**
 * Who keeps this room, the one of this `ctx.id`, or `null` if nobody does. Good for one use: a
 * stub that fails stays broken.
 */
export function upstreamOf(
  env: Env,
  room: string,
  id: Pick<DurableObjectId, "jurisdiction">,
): Upstream | null {
  const config = configOf(env)
  const { callbackUrl, agentUrl, callbackSecret } = config
  switch (modeOf(config, room)) {
    case "none":
      return null
    case "api":
      return new Remote(room, callbackUrl, callbackSecret)
    case "embedded": {
      const isReady = agentUrl && callbackSecret
      const agents = isReady ? new Remote(room, agentUrl, callbackSecret) : null
      return new Kept(stubOf(env, env.ARCHIVE, room, id), agents)
    }
    default:
      return NOWHERE
  }
}
