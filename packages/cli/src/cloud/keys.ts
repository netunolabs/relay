import { newKey } from "@netunolabs/relay-contract/keys"
import type { TicketKey } from "@netunolabs/relay-contract/ticket"
import type { RelayConfig } from "../config.ts"
import { newSecret } from "../local/keys.ts"
import { type SecretName, secretsOf } from "../wrangler.ts"
import type { AppKey, Saved } from "./saved.ts"
import { freshKey, SMOKE } from "./swap.ts"

/** The test rooms: the smoke key opens nothing else. */
const SMOKE_KINDS = ["test"]

/** The keys and the secrets of a new relay. */
export async function newSaved(): Promise<Saved> {
  const { privateJwk: smoke } = await newKey(SMOKE)
  return {
    keys: [await freshKey()],
    dropped: [],
    ...{ secret: newSecret(), callbackSecret: newSecret(), smoke },
  }
}

function publicOf({ d: _, ...jwk }: TicketKey): TicketKey {
  return jwk
}

/** While a secret is being swapped there are two, with a comma between them: the new and the old. */
export const partsOf = (secret: string): string[] =>
  secret.split(",").map((one) => one.trim())

export type Secrets = Partial<Record<SecretName, string>>

/** What the Worker receives. */
export function secretsFrom(
  { keys, smoke, secret, callbackSecret }: Saved,
  config: Partial<RelayConfig>,
): Secrets {
  const ours = keys.filter((key) => key !== undefined)
  const all = {
    TICKET_PUBLIC_KEYS: JSON.stringify({
      keys: [
        ...ours.map(({ jwk }) => publicOf(jwk)),
        { ...publicOf(smoke), kinds: SMOKE_KINDS },
      ],
    }),
    INTERNAL_SECRET: secret,
    CALLBACK_SECRET: callbackSecret,
  }
  const { required, optional } = secretsOf(config)
  return Object.fromEntries(
    [...required, ...optional].map((name) => [name, all[name]]),
  )
}

/** What your app's server reads from the environment. */
export function appEnvOf(
  saved: Saved,
  { jwk }: AppKey,
  config: Partial<RelayConfig>,
): Record<string, string> {
  const url = config.url ?? saved.url
  const { CALLBACK_SECRET: callback } = secretsFrom(saved, config)
  return {
    ...(url ? { RELAY_URL: new URL(url).origin } : {}),
    RELAY_TICKET_KEY: JSON.stringify(jwk),
    RELAY_INTERNAL_SECRET: saved.secret,
    ...(callback ? { RELAY_CALLBACK_SECRET: callback } : {}),
  }
}

/** What the CI needs to run `relay deploy` and `relay smoke` without this folder. */
export const ciEnvOf = (
  saved: Saved,
  config: Partial<RelayConfig>,
): Record<string, string> => ({
  ...secretsFrom(saved, config),
  SMOKE_KEY: JSON.stringify(saved.smoke),
})
