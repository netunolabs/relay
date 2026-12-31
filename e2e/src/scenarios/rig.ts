import { DEFAULT_LIMITS } from "@netunolabs/relay/config"
import type { TicketKey } from "@netunolabs/relay-server"
import type { Backstage } from "../backstage.ts"
import type { Pace } from "../key-swap.ts"
import { type Limits, type LimitsChange, limitsWith } from "../limits.ts"
import type { Stack } from "../stack.ts"
import { Measured } from "../steps.ts"

export interface DeployOptions {
  /** Restarts every room now, instead of within 5 min. */
  immediate?: boolean
  /** The limits that change. They stay for the next deploys. */
  set?: LimitsChange
  /** Public keys next to the key of the API. They do not stay: each deploy brings its own. */
  others?: TicketKey[]
}

/** How the ticket key is swapped: with connections this short, and at this pace. */
export interface SwapPlan {
  /** The limits that shorten a connection. They go back to the default at the end. */
  limits: LimitsChange
  pace: Pace
  /** For how long the new version is already live when `deploy` returns. */
  calmMs: number
}

/** What such a scenario does besides using the relay. */
export interface Rig {
  /** The real times. Without it, short ones, which only exercise the script. */
  isFull: boolean
  /** The relay is on Cloudflare, where a deploy reaches each room at its own time. */
  isLive: boolean
  /** How often a room delivers the doc. */
  readonly syncMs: number
  /** Deploys the relay, and returns the version that is now live. */
  deploy(options?: DeployOptions): Promise<string>
  /** Kills the whole relay, without notice. `deploy` brings it back. Only a local one can be killed. */
  crash: (() => Promise<void>) | null
  swap: SwapPlan
}

/** The relay on this machine. With `FULL=1`, with the real times. */
export function localRig({ restart, crash }: Stack): Rig {
  let limits: Limits = {}
  return {
    isFull: process.env.FULL === "1",
    isLive: false,
    syncMs: DEFAULT_LIMITS.docSyncMs,
    deploy: ({ others, set = {} } = {}) => {
      limits = limitsWith(set, limits)
      return restart({ others, vars: { LIMITS: JSON.stringify(limits) } })
    },
    crash,
    swap: {
      limits: { maxAgeMs: 6_000, sweepMs: 1_000 },
      pace: { immediate: true, rooms: 2_000, renewal: 9_000 },
      calmMs: 0,
    },
  }
}

/** A measure against its limit. Past it the step fails, and the next ones still run. */
export const within = (what: string, got: number, most: number, note = "") =>
  new Measured(
    got <= most ? "ok" : "failed",
    `${what}: ${got} of up to ${most}${note && `; ${note}`}`,
    { [what]: got, most },
  )

/** What a room says about itself. The question wakes a room that sleeps. */
export interface Info {
  version: string
  bootedAt: number
  connections: number
  /** The closed ones that have not left yet. */
  lingering: number
}

export const infoOf = ({ relay }: Backstage, room: string) =>
  relay.room(room).ask<Info>("info")
