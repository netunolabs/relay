import type { RelayConfig } from "../../config.ts"
import { misuse, Problem } from "../../problem.ts"
import { addressIn, savedIn } from "../saved.ts"
import { smoke } from "../smoke.ts"
import { configHere, hasConfig } from "../stats/here.ts"
import { type SmokeKeys, smokeKeysFrom } from "./keys.ts"

export interface SmokeAsk {
  /** Default: the URL of the relay that this folder describes. */
  address: string | undefined
  /** The version that must be live. */
  tag: string | undefined
}

function originOf(asked: string): string {
  const url = URL.parse(asked)
  if (url?.protocol === "https:" || url?.protocol === "http:") return url.origin
  throw misuse(
    `"${asked}" is not the URL of a relay: use one like https://relay.acme.com`,
  )
}

/** The ones in the environment or, without them, the ones that `relay keys` left in the folder. */
function smokeKeys(): SmokeKeys {
  const given = smokeKeysFrom(process.env)
  if (given) return given
  const saved = savedIn()
  if (saved) return { key: saved.smoke, secret: saved.secret }
  throw new Problem(
    "the smoke test enters a room with a ticket that you sign, and there is no key to sign it: run it in the folder where you ran `npx @netunolabs/relay keys`, or put SMOKE_KEY and INTERNAL_SECRET in the environment",
  )
}

/** What the folder asks of the relay at this URL, if that is the one it describes. */
function configOf(url: string): RelayConfig | null {
  if (!hasConfig()) return null
  const config = configHere()
  const mine = config.url ?? savedIn()?.url
  return mine && new URL(mine).origin === url ? config : null
}

/** Runs the smoke test and returns the exit code of the process. */
export async function runSmoke({ address, tag }: SmokeAsk): Promise<number> {
  const url =
    address === undefined ? addressIn(configHere()) : originOf(address)
  const config = configOf(url)
  const passed = await smoke({
    ...{ url, ...smokeKeys(), ...(config ? { config } : {}) },
    ...(tag === undefined ? {} : { version: tag }),
    say: (line) => process.stdout.write(`${line}\n`),
  })
  return passed ? 0 : 1
}
