import { existsSync } from "node:fs"
import { join } from "node:path"
import type { RelayConfig } from "../config.ts"
import { misuse } from "../problem.ts"
import { appEnvOf, ciEnvOf, newSaved } from "./keys.ts"
import {
  doubtIn,
  envLines,
  linesWith,
  nextLines,
  welcome,
} from "./keys-text.ts"
import { learnIn } from "./learn.ts"
import { FILE, type Saved, save, savedIn } from "./saved.ts"
import { configHere } from "./stats/here.ts"
import {
  currentOf,
  SMOKE,
  stepOf,
  withNew,
  withNewSmoke,
  without,
} from "./swap.ts"

const print = (lines: string[]) =>
  void process.stdout.write(`${lines.join("\n")}\n`)
/** Kept out of the output that people send to a `.env`. */
const note = (lines: string[]) => console.error(lines.join("\n"))

/** The config of this folder. A person who deploys with the button does not have one yet. */
const configIn = (root: string): Partial<RelayConfig> =>
  existsSync(join(root, "netuno-relay.json")) ? configHere(root) : {}

/** What the folder knows after asking the live relay, and why it may not be everything. */
async function latestIn(root: string, config: Partial<RelayConfig>) {
  const learned = await learnIn(root, config)
  if (learned) return { saved: learned.saved, doubt: doubtIn(learned) }
  throw misuse(
    `there is no ${FILE} in this folder: run \`npx @netunolabs/relay keys\` first`,
  )
}

/** `relay keys`: creates them the first time, and after that only says where things are. */
export async function runKeys(root = process.cwd()): Promise<number> {
  const config = configIn(root)
  if (!savedIn(root)) {
    const saved = await newSaved()
    save(root, saved)
    print(welcome(saved, config))
    return 0
  }
  const { saved, doubt } = await latestIn(root, config)
  print([
    `The key in use is ${currentOf(saved).jwk.kid}, in ${FILE}. Nothing changed`,
    ...linesWith(saved, doubt),
    "What goes on your app's server: npx @netunolabs/relay keys show",
  ])
  return 0
}

export async function runAdd(root = process.cwd()): Promise<number> {
  const { saved: before } = await latestIn(root, configIn(root))
  const saved = await withNew(before)
  save(root, saved)
  print([`Created ${saved.keys[1]?.jwk.kid}`, ...nextLines(saved)])
  return 0
}

export async function runDrop(
  kid: string,
  force: boolean,
  root = process.cwd(),
): Promise<number> {
  const { saved: before, doubt } = await latestIn(root, configIn(root))
  const isSmoke = [SMOKE, before.smoke.kid].includes(kid)
  const saved: Saved = isSmoke
    ? await withNewSmoke(before)
    : without(before, kid, { force, doubt })
  save(root, saved)
  const isChanged = currentOf(before).jwk.kid !== currentOf(saved).jwk.kid
  print([
    isSmoke
      ? `${before.smoke.kid} is removed from here, and ${saved.smoke.kid} takes its place`
      : `${kid} is removed from here`,
    ...(saved.dropped.length ? linesWith(saved, doubt) : []),
    ...(isChanged
      ? [
          "Change the one on your app's server now: npx @netunolabs/relay keys show",
        ]
      : []),
  ])
  return 0
}

export async function runShow(
  isCi: boolean,
  root = process.cwd(),
): Promise<number> {
  const config = configIn(root)
  const { saved, doubt } = await latestIn(root, config)
  if (isCi) {
    print(envLines(ciEnvOf(saved, config)))
    note([
      "",
      "Put these in the environment of your CI, without the quotes. `relay deploy` also needs a CLOUDFLARE_API_TOKEN and, if it sees more than one account, the CLOUDFLARE_ACCOUNT_ID",
    ])
    return 0
  }
  const key = currentOf(saved)
  print(envLines(appEnvOf(saved, key, config)))
  if (!(config.url ?? saved.url))
    note(["", "RELAY_URL is missing: it is the URL that the deploy will print"])
  if (stepOf(saved).at === "switch") {
    key.shown = Date.now()
    save(root, saved)
  }
  if (saved.keys[1] || doubt) note(["", ...linesWith(saved, doubt)])
  return 0
}
