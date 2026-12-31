import type { Mode } from "@netunolabs/relay/config"
import type { Backstage } from "./backstage.ts"
import type { Work } from "./perform.ts"
import { agents } from "./scenarios/agents.ts"
import { apart } from "./scenarios/apart.ts"
import { contract } from "./scenarios/contract.ts"
import { conversation } from "./scenarios/conversation.ts"
import { crash } from "./scenarios/crash.ts"
import { crowded } from "./scenarios/crowded.ts"
import { deploy } from "./scenarios/deploy.ts"
import { disabled } from "./scenarios/disabled.ts"
import { doc } from "./scenarios/doc.ts"
import { door } from "./scenarios/door.ts"
import { full } from "./scenarios/full.ts"
import { ghost } from "./scenarios/ghost.ts"
import { NO_BLOCKS, NO_ROUTE } from "./scenarios/only.ts"
import { outage } from "./scenarios/outage.ts"
import { pace } from "./scenarios/pace.ts"
import { queue } from "./scenarios/queue.ts"
import type { Rig } from "./scenarios/rig.ts"
import { room } from "./scenarios/room.ts"
import { sleeping } from "./scenarios/sleep.ts"
import { story } from "./scenarios/story.ts"
import { swap } from "./scenarios/swap.ts"
import { thousand } from "./scenarios/thousand.ts"
import { Skipped, type Step } from "./steps.ts"

type Scenario = (backstage: Backstage, step: Step, rig: Rig) => Promise<unknown>

/** They run everywhere. */
const ALL: Record<string, Scenario> = {
  ...{ contract, door, room, doc, conversation, queue, story, crowded },
  ...{ disabled, apart },
}

/** Only a live relay proves what they check. On this machine, they run only by name. */
const LIVE: Record<string, Scenario> = {
  ...{ agents, sleep: sleeping, deploy, swap, ghost, thousand, full },
  ...{ pace, outage },
}

/** On this machine only: nobody kills a process of Cloudflare. */
const LOCAL: Record<string, Scenario> = { crash }

/** The ones that open no block, and also run in `none`. */
const BARE = new Set([
  ...["door", "room", "disabled", "apart"],
  ...["sleep", "swap", "ghost", "thousand"],
])

/** The ones that measure the delivery to the API, or take it down. */
const OVER_ROUTE = new Set(["agents", "outage"])

/** Why a whole scenario does not run in this mode, or null. */
function lackOf(name: string, mode: Mode, { isLive }: Rig): string | null {
  if (isLive && Object.hasOwn(LOCAL, name))
    return "only a local relay can be killed"
  if (name === "disabled")
    return mode === "none" ? null : "only `none` refuses a block"
  if (name === "apart")
    return mode === "api" ? "in `api`, the API keeps the rooms" : null
  if (mode === "none" && !BARE.has(name)) return NO_BLOCKS
  return mode !== "api" && OVER_ROUTE.has(name) ? NO_ROUTE[mode] : null
}

/**
 * The scenarios with these names or, without names, all that this place and mode have. One
 * asked by name in the wrong mode is a skipped step.
 */
export function scenarios(
  backstage: Backstage,
  names: string[],
  rig: Rig,
): [name: string, work: Work][] {
  const { mode } = backstage
  const known = { ...LIVE, ...ALL, ...LOCAL }
  const unknown = names.filter((name) => !Object.hasOwn(known, name))
  if (unknown.length) throw new Error(`no such scenario: ${unknown.join()}`)
  const lack = (name: string) => lackOf(name, mode, rig)
  const here = Object.keys({ ...ALL, ...(rig.isLive ? LIVE : LOCAL) })
  const chosen = names.length ? names : here.filter((name) => !lack(name))
  return Object.entries(known)
    .filter(([name]) => chosen.includes(name))
    .map(([name, run]) => [
      name,
      (step) => {
        const why = lack(name)
        if (why) return step(name, async () => new Skipped(why))
        // A scenario that fails midway would leave the API broken for the next one.
        return run(backstage, step, rig).finally(() => backstage.faults.clear())
      },
    ])
}
