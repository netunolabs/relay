import { join } from "node:path"
import type { RelayConfig } from "../config.ts"
import type { Stop } from "../local/stop.ts"
import { Problem } from "../problem.ts"
import type { WranglerConfig } from "../wrangler.ts"
import { adviceFor } from "./advice.ts"
import type { Learned } from "./learn.ts"
import { FILE, type Saved } from "./saved.ts"
import { openScratch } from "./scratch.ts"
import { runWrangler, type Tool } from "./wrangler.ts"

const BRING = `If another computer deployed it, bring the ${FILE} from there`
const STRANGER = `the live relay does not know the secret of this folder, and a deploy from here may drop the people in it. ${BRING}. If a rollback brought the old secret back, put both in the \`secret\` of ${FILE}: <new>,<old>. To swap it now, as after a leak, use --immediate`
const UNSURE = `A deploy with a key that it does not know drops the people in it. ${BRING}. If nobody is in it, or to swap the key now, use --immediate`

const ANOTHER =
  "If it is not a relay, choose another `name` in netuno-relay.json: --immediate would replace it"

/** What Cloudflare answers about a Worker that does not exist. */
const MISSING = 10007

/** The keys that the live relay accepts, and that this folder has never seen. */
function foreignIn(saved: Saved, kids: string[]): string[] {
  const keys = saved.keys.flatMap((key) => key?.jwk ?? [])
  const ours = [...keys, ...saved.dropped, saved.smoke].map(({ kid }) => kid)
  return kids.filter((kid) => !ours.includes(kid))
}

interface Ask {
  root: string
  env: NodeJS.ProcessEnv
  tool: Tool
  config: RelayConfig
  wrangler: WranglerConfig
  /** Nothing is deployed: what would stop the deploy becomes a warning. */
  isDry: boolean
}

/** Asks Cloudflare whether the account already has a Worker with this name. */
async function hasWorker(
  { root, env, tool, config, wrangler }: Ask,
  stop: Stop,
): Promise<boolean> {
  const { name } = config
  process.stdout.write(
    `Asking Cloudflare whether there is already a Worker named ${name}\n`,
  )
  const scratch = openScratch()
  try {
    const file = scratch.write("wrangler.json", wrangler)
    const { isDone, failure, said } = await runWrangler(tool, {
      ...{ cwd: root, env, stop, isQuiet: true },
      args: [
        ...["deployments", "list", "--name", name, "--json"],
        // Its own config, not the one of an app in the same folder.
        ...["--config", file],
      ],
      report: join(scratch.path, "report.ndjson"),
    })
    if (isDone) return true
    // After a Ctrl+C the answer does not matter: the caller stops.
    if (failure?.code === MISSING || stop.isAsked) return false
    const advice = adviceFor(failure, config)
    if (!advice) console.error(said.trim())
    throw new Problem(
      `could not tell whether your account already has a Worker named ${name}: ${advice ?? "the reason is right above"}`,
    )
  } finally {
    scratch.remove()
  }
}

/** Throws if a deploy with the keys of this folder may drop someone. Returns the doubt that is left. */
async function doubtIn(
  { saved, known, url, live }: Learned,
  name: string,
  isTaken: () => Promise<boolean>,
): Promise<string | null> {
  if (known.is === "stranger") throw new Problem(STRANGER)
  if (known.is === "known") {
    const foreign = foreignIn(saved, known.kids).join(", ")
    if (!foreign) return null
    throw new Problem(
      `the live relay accepts the key ${foreign}, which is not in this folder: a deploy removes it, and drops whoever entered with it. If another computer created it, the ${FILE} here is an old copy: bring the one from there. If it came back with a rollback, or to remove it now, use --immediate`,
    )
  }
  const at = url ? ` at ${url}` : ""
  const doubt = `could not check which keys the relay${at} accepts: ${known.why}`
  if (saved.keys.some((key) => key?.landed !== undefined)) return doubt
  if (live && typeof live === "object") throw new Problem(`${doubt}. ${UNSURE}`)
  // A deploy from here has already left for Cloudflare: a Worker there has a key of this folder.
  if (saved.keys.some((key) => key?.sent !== undefined)) return doubt
  if (!(await isTaken())) return null
  const way = url
    ? `${url} did not answer: ${known.why}. Check the \`url\` in netuno-relay.json`
    : "If it is your relay, put its `url` in netuno-relay.json, and the key can be checked"
  throw new Problem(
    `this account already has a Worker named ${name}, and there is no way to tell whether it accepts the key of this folder. ${ANOTHER}. ${way}. ${UNSURE}`,
  )
}

/**
 * Throws if this deploy may drop people who entered with keys that this folder does not have.
 * Returns the doubt that the deploy goes on with, or null.
 */
export async function meet(
  ask: Ask,
  learned: Learned,
  stop: Stop,
): Promise<string | null> {
  try {
    return await doubtIn(learned, ask.config.name, () => hasWorker(ask, stop))
  } catch (e) {
    if (ask.isDry && e instanceof Problem) return e.message
    throw e
  }
}
