import { existsSync } from "node:fs"
import { join } from "node:path"
import manifest from "../../package.json" with { type: "json" }
import type { Values } from "../args.ts"
import type { flags } from "../commands/deploy.ts"
import { isWorkersDev, type RelayConfig } from "../config.ts"
import { Stop } from "../local/stop.ts"
import { misuse, Problem } from "../problem.ts"
import { WORKER, wranglerFor } from "../worker.ts"
import type { WranglerConfig } from "../wrangler.ts"
import { adviceFor, isHalfDone } from "./advice.ts"
import { nextLines } from "./keys-text.ts"
import { learnIn } from "./learn.ts"
import { awaitVersion, type Live, liveAt } from "./live.ts"
import { meet } from "./meet.ts"
import { type Payload, payloadIn, smokeKeysFor } from "./payload.ts"
import { type Saved, save, savedIn } from "./saved.ts"
import { openScratch } from "./scratch.ts"
import type { SmokeKeys } from "./smoke/keys.ts"
import { smoke } from "./smoke.ts"
import { configHere } from "./stats/here.ts"
import { afterDeploy, beforeDeploy, neverSent } from "./swap.ts"
import {
  findWrangler,
  type Outcome,
  runWrangler,
  type Tool,
} from "./wrangler.ts"

const CONFIG_FILE = "netuno-relay.json"
/** The exit code of a process that a signal stopped. */
const INTERRUPTED = 130
const SHOW = "What goes on your app's server: npx @netunolabs/relay keys show"

type DeployFlags = Values<typeof flags>
/** The live relay, why it is not known, or null when there is nowhere to look. */
type Before = Live | string | null

const isLive = (before: Before): before is Live =>
  before !== null && typeof before === "object"

export interface Place {
  /** The project folder, with `netuno-relay.json` in it. */
  root: string
  env: NodeJS.ProcessEnv
  /** Where to look for wrangler. */
  places: string[]
  /** How long the URL has to answer with the new version, in ms. */
  patience?: number
}

interface Plan extends Place {
  config: RelayConfig
  wrangler: WranglerConfig
  tool: Tool
  payload: Payload | null
  /** The name of the version, in the logs and in `/healthz`. */
  tag: string
  isDry: boolean
  isImmediate: boolean
}

const say = (line: string) => void process.stdout.write(`${line}\n`)

function configFor(root: string): RelayConfig {
  if (existsSync(join(root, CONFIG_FILE))) return configHere(root)
  throw new Problem(
    `there is no ${CONFIG_FILE} in ${root}. The smallest one that works is { "name": "my-relay", "origins": ["https://app.acme.com"] }, with the origin of your app`,
  )
}

/** Without one asked for, each deploy gets its own: the tag is how we know that it arrived. */
function tagFrom(asked: string | undefined): string {
  if (asked === undefined)
    return `${manifest.version}-${Math.floor(Date.now() / 1_000).toString(36)}`
  // The name goes into a metrics query, which only accepts these.
  if (/^[\w.:@/+-]{1,100}$/.test(asked)) return asked
  throw misuse(
    `--tag: "${asked}" is not valid. Use up to 100 letters, numbers and . _ : @ / + -`,
  )
}

async function planFor(flags: DeployFlags, place: Place): Promise<Plan> {
  const { root, env, places } = place
  const isDry = !!flags["dry-run"]
  const tag = tagFrom(flags.tag)
  const config = configFor(root)
  const payload = await payloadIn(root, config, env)
  if (!payload && !isDry)
    throw new Problem(
      "there are no keys to deploy: run `npx @netunolabs/relay keys` in this folder. In CI, put TICKET_PUBLIC_KEYS and the secrets in the environment: `npx @netunolabs/relay keys show --ci` prints them",
    )
  return {
    ...{ ...place, config, wrangler: wranglerFor(config), payload, tag },
    tool: findWrangler(places, env),
    ...{ isDry, isImmediate: !!flags.immediate },
  }
}

const kidsOf = ({ keys }: Payload) => keys.map(({ kid }) => kid).join(", ")

function describeSecrets(payload: Payload | null): string {
  if (!payload) return "none here, and the real deploy needs them"
  const names = Object.keys(payload.secrets).map((name) =>
    name === "TICKET_PUBLIC_KEYS" ? `${name} (${kidsOf(payload)})` : name,
  )
  return `${names.join(", ")}, ${payload.from}`
}

function describeLive(url: string | null, before: Before) {
  if (!url || before === null)
    return "not known yet: this is the first deploy from here"
  if (!isLive(before)) return `${url} did not answer: ${before}`
  const { version, release, mode, flaw } = before
  const what = `${version}, of relay ${release}, in ${mode} mode`
  return `${url} runs ${what}${flaw ? `, and without ${flaw}` : ""}`
}

/** What is live, and what would be deployed. */
function describe(plan: Plan, url: string | null, before: Before) {
  const { config, tag, payload, isImmediate } = plan
  const { name, upstream: mode = "embedded" } = config
  say(`Live     ${describeLive(url, before)}`)
  say(`Deploy   ${tag}, to the Worker ${name}, in ${mode} mode`)
  say(`Secrets  ${describeSecrets(payload)}`)
  if (isLive(before) && before.mode !== mode)
    say(
      `Warning  the mode changes from ${before.mode} to ${mode}: the open rooms go on with what they have, and the others now come from whoever keeps the rooms in ${mode}`,
    )
  if (isLive(before) && before.version === tag)
    say(
      `Warning  ${tag} is already the live version: with the same name, there is no way to see when the new one arrives, and the smoke test may walk through the old one`,
    )
  if (isImmediate)
    say("Warning  every room restarts now, and the people in them reconnect")
}

function argsFor(plan: Plan, write: (name: string, value: unknown) => string) {
  const { wrangler, payload, tag, isDry, isImmediate } = plan
  return [
    ...["deploy", "--config", write("wrangler.json", wrangler)],
    // The code and the secrets go in the same version: with two commands, a room could wake with
    // one and without the other.
    ...(payload
      ? ["--secrets-file", write("secrets.json", payload.secrets)]
      : []),
    ...["--tag", tag],
    ...(isImmediate ? ["--durable-objects-code-update-mode", "immediate"] : []),
    ...(isDry ? ["--dry-run"] : []),
  ]
}

/** Runs wrangler with the secrets in a file that is deleted, whether it works or not. */
async function upload(plan: Plan, stop: Stop): Promise<Outcome> {
  const { root, env, tool } = plan
  say(`Running wrangler ${tool.version}`)
  const scratch = openScratch()
  try {
    return await runWrangler(tool, {
      ...{ cwd: root, env, stop },
      args: argsFor(plan, scratch.write),
      report: join(scratch.path, "report.ndjson"),
    })
  } finally {
    scratch.remove()
  }
}

/** Where the relay is: the URL in the config, or the one that Cloudflare gave on `workers.dev`. */
function addressFrom({ config }: Plan, { targets }: Outcome): string {
  const given = targets
    .flatMap((target) => URL.parse(target) ?? [])
    .find(({ hostname }) => isWorkersDev(hostname))
  const asked = config.url ? new URL(config.url) : undefined
  const isOwn = asked && !isWorkersDev(asked.hostname)
  const found = isOwn ? asked : (given ?? asked)
  if (found) return found.origin
  throw new Problem(
    `the relay was deployed, and wrangler did not say at which URL: find it in the Cloudflare dashboard, and put it as \`url\` in ${CONFIG_FILE}`,
  )
}

/** Writes down what was learned about the live relay, if this folder keeps keys. */
function note(root: string, learn: (saved: Saved) => Partial<Saved>) {
  const saved = savedIn(root)
  if (saved) save(root, { ...saved, ...learn(saved) })
}

async function finish(
  plan: Plan,
  outcome: Outcome,
  smokeKeys: SmokeKeys | null,
  before: Before,
  stop: Stop,
): Promise<number> {
  const { config, payload, tag, root, patience } = plan
  const url = addressFrom(plan, outcome)
  // Before the wait: if it ends badly, the folder still knows where to look for what was deployed.
  note(root, () => ({ url }))
  if (config.url && new URL(config.url).origin !== url)
    throw new Problem(
      `the relay was deployed at ${url}, and the \`url\` in ${CONFIG_FILE} is another one: the relay would refuse every ticket. Change the \`url\`, or remove it, and run it again`,
    )
  say(`Waiting for ${url} to answer with ${tag}`)
  const live = await awaitVersion({
    ...{ name: config.name, url, version: tag },
    customDomain: config.customDomain,
    ...{ isStopped: () => stop.isAsked },
    ...(patience === undefined ? {} : { limit: patience }),
  })
  if (!live) return INTERRUPTED
  if (payload) note(root, (saved) => afterDeploy(saved, payload.keys))
  if (live.flaw)
    say(
      `Warning  the relay is live without ${live.flaw}, and the rooms do not open`,
    )
  if (smokeKeys) {
    const target = { url, version: tag, config, ...smokeKeys }
    const passed = await smoke({ ...target, say })
    const way = isLive(before)
      ? `To go back to the previous version, with its secrets: npx wrangler rollback --name ${config.name}`
      : "Fix it, and run `npx @netunolabs/relay deploy` again"
    if (!passed)
      throw new Problem(
        `${tag} is live at ${url}, and the smoke test failed. ${way}`,
      )
  }
  say(`The relay is live at ${url}`)
  const saved = savedIn(root)
  if (saved) for (const line of [...nextLines(saved), SHOW]) say(line)
  return 0
}

/** Deploys the relay of this folder, and returns the exit code of the process. */
export async function runDeploy(
  flags: DeployFlags,
  place: Place = {
    root: process.cwd(),
    env: process.env,
    places: [process.cwd(), WORKER],
  },
): Promise<number> {
  const plan = await planFor(flags, place)
  const { root, env, config, payload, isDry } = plan
  const smokeKeys =
    payload && !isDry && !flags["no-smoke"] ? smokeKeysFor(payload, env) : null
  // What is learned here is saved in the folder: after a rollback, the waits of the swap start over.
  const learned = payload?.saved ? await learnIn(root, config) : null
  const url = learned ? learned.url : (config.url ?? savedIn(root)?.url ?? null)
  const before = learned ? learned.live : url ? await liveAt(url) : null
  describe(plan, url, before)
  const stop = new Stop()
  try {
    if (learned && !plan.isImmediate) {
      const doubt = await meet(plan, learned, stop)
      if (stop.isAsked) {
        say("Interrupted: nothing was deployed")
        return INTERRUPTED
      }
      if (doubt) say(`Warning  ${doubt}`)
    }
    if (isDry) say(JSON.stringify(plan.wrangler, null, 2))
    const at = Date.now()
    // Before the upload: a cut in the middle of it does not say whether the version arrived.
    if (payload && !isDry)
      note(root, (saved) => beforeDeploy(saved, payload.keys, at))
    const outcome = await upload(plan, stop)
    if (!outcome.isDone) {
      if (stop.isAsked) {
        say(
          "Interrupted: the new version may or may not be deployed. Run it again",
        )
        return INTERRUPTED
      }
      const { failure } = outcome
      if (config.url && isHalfDone(failure, config)) {
        const { origin } = new URL(config.url)
        note(root, () => ({ url: origin }))
      }
      const advice = adviceFor(failure, config)
      throw new Problem(
        `wrangler stopped: ${advice ?? "the reason is right above"}`,
      )
    }
    if (isDry) {
      say("Nothing was deployed: this was a --dry-run")
      return 0
    }
    if (outcome.isCanceled) {
      note(root, (saved) => neverSent(saved, at))
      throw new Problem("you answered no to wrangler, and nothing was deployed")
    }
    return await Promise.race([
      finish(plan, outcome, smokeKeys, before, stop),
      stop.asked.then(() => {
        say(
          "The new version is deployed, and it was not checked: run `npx @netunolabs/relay smoke`",
        )
        return INTERRUPTED
      }),
    ])
  } finally {
    stop.forget()
  }
}
