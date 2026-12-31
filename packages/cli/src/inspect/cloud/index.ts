import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isObject } from "@netunolabs/relay-contract"
import { newKey } from "@netunolabs/relay-contract/keys"
import { Relay } from "@netunolabs/relay-server"
import manifest from "../../../package.json" with { type: "json" }
import { addressIn } from "../../cloud/saved.ts"
import { parseConfig, type RelayConfig } from "../../config.ts"
import { Problem } from "../../problem.ts"
import type { CloudAsk, LogsAsk, Panel, Source, Status } from "../protocol.ts"
import { badRequest } from "../refused.ts"
import { type Cloudflare, cloudflareFrom } from "./cloudflare.ts"
import { contentOf } from "./content.ts"
import { measuredBy, pageOf } from "./measured.ts"
import * as sql from "./queries.ts"
import { logOf, numbered } from "./rows.ts"

const CONFIG_FILE = "netuno-relay.json"
const HEALTH_MS = 5_000

function configIn(root: string): RelayConfig {
  const file = join(root, CONFIG_FILE)
  if (existsSync(file)) return parseConfig(readFileSync(file, "utf8"))
  throw new Problem(
    `there is no ${CONFIG_FILE} in ${root}: run it in the folder that has the one of the live relay`,
  )
}

/** The version that is live. With no answer, this package's: the rest of the screen does not need it. */
async function releaseOf(url: string): Promise<string> {
  try {
    const signal = AbortSignal.timeout(HEALTH_MS)
    const said: unknown = await (
      await fetch(new URL("/healthz", url), { signal })
    ).json()
    if (isObject(said) && typeof said.release === "string") return said.release
  } catch {}
  return manifest.version
}

/** Talks to the live relay with the internal secret. The ticket key signs nothing. */
async function relayAt(url: string, env: CloudAsk["env"]): Promise<Relay> {
  const { RELAY_INTERNAL_SECRET: secret } = env
  if (!secret)
    throw new Problem(
      "missing RELAY_INTERNAL_SECRET: --content asks the rooms, and they only answer a call signed with it",
    )
  const { privateJwk: key } = await newKey("inspect")
  return new Relay({ url, key, secret })
}

function knownIn(cloudflare: Cloudflare, dataset: string) {
  const met = new Set<string>()
  return async (room: string): Promise<boolean> => {
    if (met.has(room)) return true
    const [row] = await cloudflare.metrics(sql.known(dataset, room))
    if (Number(row?.total) > 0) met.add(room)
    return met.has(room)
  }
}

/** The live relay, read-only, with what Cloudflare keeps about it. */
export async function openCloud(ask: CloudAsk): Promise<Source> {
  const { root, env, content, say } = ask
  const config = configIn(root)
  const { name, metrics: dataset, upstream: mode = "embedded" } = config
  const url = addressIn(config, root)
  const cloudflare = cloudflareFrom(env)
  if (content && !dataset)
    throw new Problem(
      `missing \`metrics\` in ${CONFIG_FILE}: --content needs the list of rooms, which comes from them`,
    )
  const relay = content ? await relayAt(url, env) : null
  const from = { account: cloudflare.account, script: name }
  // A refused token stops here, in the terminal, and not in each part of the screen.
  if (dataset) await cloudflare.metrics("SELECT 'relay' AS message")
  try {
    await cloudflare.logs(sql.logs(from, { minutes: 1, max: 1 }))
  } catch (e) {
    if (!dataset) throw e
    say(`no logs: ${(e as Error).message}`)
  }

  const panels: Panel[] = [
    ...(dataset ? (["rooms", "calls", "metrics"] as const) : []),
    ...(["logs"] as const),
    ...(relay ? (["people", "content"] as const) : []),
  ]
  const status: Status = {
    ...{ place: "cloud", version: await releaseOf(url), url, mode },
    ...{ api: config.callbackUrl ?? null, folder: null, panels },
    ...{ agent: config.agentUrl ?? config.callbackUrl ?? null, at: Date.now() },
  }
  say(
    dataset
      ? "Everything on the screen is from the last 24 h"
      : `Without \`metrics\` in ${CONFIG_FILE}, there are only the logs of the last 24 h`,
  )
  if (relay)
    say(
      "With --content, opening a room wakes it on the live relay, and shows what people wrote",
    )
  return {
    status: async () => status,
    ...(dataset ? measuredBy(cloudflare, dataset, config, say) : {}),
    async logs({ level, ...ask }: LogsAsk) {
      if (level && !/^[a-z]+$/.test(level))
        throw badRequest(`"${level}" is not a log level`)
      const page = { ...pageOf(ask), ...(level ? { level } : {}) }
      const read = async (max: number) =>
        (await cloudflare.logs(sql.logs(from, { ...page, max }))).map(logOf)
      return numbered(read, { before: ask.before, max: page.max })
    },
    ...(relay && dataset
      ? contentOf(relay, knownIn(cloudflare, dataset), mode === "embedded")
      : {}),
  }
}
