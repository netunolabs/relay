import type { ApiRoute, ChaosAsk, LineTarget } from "../api/protocol.ts"

/** Where a fault applies: the chosen room, and one of its tabs or all of them. */
export interface Aim {
  room: string | null
  line: string | null
}

export interface ApiForm {
  route: ApiRoute
  how: "status" | "slow" | "lost"
  status: number
  ms: number
}

/** `null` lasts until someone clears it. */
export type Lasting = number | null

/** What a network fault hits. `null` while no room and no tab is chosen. */
export function targetOf({ room, line }: Aim): LineTarget | null {
  if (line) return { line }
  return room ? { room } : null
}

const lasting = (ms: Lasting) => (ms === null ? {} : { for: ms })

/** With a time limit, nobody it hits comes back before the end. */
export const cutAsk = (target: LineTarget, ms: Lasting): ChaosAsk => ({
  do: "cut",
  ...target,
  ...lasting(ms),
})

export const freezeAsk = (target: LineTarget, ms: Lasting): ChaosAsk => ({
  do: "freeze",
  ...target,
  ...lasting(ms),
})

/** The jitter is a third of the delay: enough to notice, and still the same delay. */
export const latencyAsk = (
  target: LineTarget,
  ms: number,
  time: Lasting,
): ChaosAsk => ({
  ...{ do: "latency", ...target, ms, jitter: Math.round(ms / 3) },
  ...lasting(time),
})

export function apiAsk(form: ApiForm, time: Lasting): ChaosAsk {
  const { route, how, status, ms } = form
  const more = { status: { status }, slow: { ms }, lost: {} }[how]
  return { do: "api", route, how, ...more, ...lasting(time) }
}
