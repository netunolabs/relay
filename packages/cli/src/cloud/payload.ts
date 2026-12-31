import { existsSync } from "node:fs"
import { join } from "node:path"
import { isObject } from "@netunolabs/relay-contract"
import { flawOf } from "@netunolabs/relay-contract/keys"
import type { TicketKey } from "@netunolabs/relay-contract/ticket"
import type { RelayConfig } from "../config.ts"
import { FOLDER, hasKeys, LOCAL, savedKeys } from "../local/keys.ts"
import { Problem } from "../problem.ts"
import { type SecretName, secretsOf } from "../wrangler.ts"
import { partsOf, type Secrets, secretsFrom } from "./keys.ts"
import { FILE, type Saved, savedIn } from "./saved.ts"
import { type SmokeKeys, smokeKeysFrom } from "./smoke/keys.ts"

type Env = Record<string, string | undefined>

/** What is deployed along with the code. */
export interface Payload {
  secrets: Secrets
  /** The public keys inside them. */
  keys: TicketKey[]
  /** Where they came from, for the person who runs it. */
  from: string
  /** The keys of this folder, if they came from it. */
  saved: Saved | null
}

const NAMES: SecretName[] = [
  "TICKET_PUBLIC_KEYS",
  "INTERNAL_SECRET",
  "CALLBACK_SECRET",
]
const MIN_SECRET = 32

/** The keys in this text, or throws saying what is wrong with it, without showing it. */
async function keysIn(text: string): Promise<TicketKey[]> {
  let list: unknown
  try {
    list = JSON.parse(text)
  } catch {}
  const keys = isObject(list) && Array.isArray(list.keys) ? list.keys : null
  if (!keys?.length || !keys.every(isObject))
    throw new Error('not a list of keys in JSON, like {"keys":[…]}')
  for (const key of keys) {
    const flaw = await flawOf(key)
    if (flaw) throw new Error(flaw)
  }
  const kids = new Set(keys.map(({ kid }) => kid))
  if (kids.size < keys.length) throw new Error("two keys have the same kid")
  return keys
}

// `relay keys show --ci` puts quotes around each value, and a person may paste them along.
const isQuoted = (text: string) => /^['"]|['"]$/.test(text)
const UNQUOTE = "came in quotes: paste it without them"

const isShort = (secret: string) =>
  partsOf(secret).some((one) => one.length < MIN_SECRET)

/** What is wrong with these secrets, one line per problem. */
async function flawsIn(
  secrets: Secrets,
  config: RelayConfig,
): Promise<string[]> {
  const { required } = secretsOf(config)
  const flaws = required
    .filter((name) => !secrets[name])
    .map((name) => `${name}: missing`)
  const { TICKET_PUBLIC_KEYS: keys, ...others } = secrets
  if (keys && isQuoted(keys)) flaws.push(`TICKET_PUBLIC_KEYS: ${UNQUOTE}`)
  else if (keys)
    await keysIn(keys).catch(({ message }: Error) =>
      flaws.push(`TICKET_PUBLIC_KEYS: ${message}`),
    )
  for (const [name, value] of Object.entries(others))
    if (partsOf(value).some(isQuoted)) flaws.push(`${name}: ${UNQUOTE}`)
    else if (isShort(value))
      flaws.push(`${name}: has fewer than ${MIN_SECRET} characters`)
  return flaws
}

/** Whether any of this is from `relay start`, which lives on a developer's disk. */
function isLocal(root: string, keys: TicketKey[], secrets: Secrets): boolean {
  if (keys.some(({ kid }) => kid === LOCAL)) return true
  if (!hasKeys(join(root, FOLDER))) return false
  const { key, secret, callbackSecret } = savedKeys(root)
  const { INTERNAL_SECRET = "", CALLBACK_SECRET = "" } = secrets
  const used = [...partsOf(INTERNAL_SECRET), ...partsOf(CALLBACK_SECRET)]
  return (
    keys.some(({ x }) => x === key.x) ||
    [secret, callbackSecret].some((one) => used.includes(one))
  )
}

const isIn = (env: Env) => NAMES.some((name) => env[name])

function fromEnv(env: Env, config: RelayConfig): Secrets {
  const { required, optional } = secretsOf(config)
  const given = [...required, ...optional].flatMap((name) => {
    const value = env[name]?.trim()
    return value ? [[name, value]] : []
  })
  return Object.fromEntries(given)
}

/**
 * The secrets of the deploy, already checked: all from the environment or all from this folder.
 * Null if neither has them.
 */
export async function payloadIn(
  root: string,
  config: RelayConfig,
  env: Env,
): Promise<Payload | null> {
  const saved = isIn(env) ? null : savedIn(root)
  if (!saved && !isIn(env)) return null
  const secrets = saved ? secretsFrom(saved, config) : fromEnv(env, config)
  const from = saved ? `from ${FILE}` : "from the environment"
  const flaws = await flawsIn(secrets, config)
  if (flaws.length)
    throw new Problem(
      [
        `the secrets ${from} have problems, and nothing was deployed:`,
        ...flaws.map((flaw) => `  ${flaw}`),
        ...(saved || !existsSync(join(root, FILE))
          ? []
          : [
              `With one of them in the environment, ${FILE} is not read: remove them from there to use the file`,
            ]),
      ].join("\n"),
    )
  const keys = await keysIn(secrets.TICKET_PUBLIC_KEYS ?? "")
  if (isLocal(root, keys, secrets))
    throw new Problem(
      `the secrets ${from} are the ones of \`relay start\`: anyone who can read the disk of this computer could enter the live relay. Create the ones for the cloud with \`npx @netunolabs/relay keys\``,
    )
  return { secrets, keys, from, saved }
}

/** The keys of the smoke test, from where the secrets came. Checks that the relay will accept them. */
export function smokeKeysFor({ keys, saved }: Payload, env: Env): SmokeKeys {
  if (!saved && isQuoted(env.SMOKE_KEY?.trim() ?? ""))
    throw new Problem(`SMOKE_KEY ${UNQUOTE}`)
  const found = saved
    ? { key: saved.smoke, secret: saved.secret }
    : smokeKeysFrom({
        SMOKE_KEY: env.SMOKE_KEY,
        INTERNAL_SECRET: env.INTERNAL_SECRET,
      })
  if (!found)
    throw new Problem(
      "missing SMOKE_KEY, which signs the tickets of the smoke test, and INTERNAL_SECRET. `npx @netunolabs/relay keys show --ci` prints both. Without them, use --no-smoke",
    )
  if (!keys.some(({ kid, x }) => kid === found.key.kid && x === found.key.x))
    throw new Problem(
      `the smoke key (${found.key.kid}) is not in TICKET_PUBLIC_KEYS, and the relay would refuse it. Put its public key there, or use --no-smoke`,
    )
  return found
}
