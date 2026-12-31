import { isObject } from "@netunolabs/relay-contract"
import { isPublicX, type TicketKey } from "@netunolabs/relay-contract/ticket"
import { Problem } from "../../problem.ts"

type Env = Record<string, string | undefined>

export interface SmokeKeys {
  /** Signs the tickets of the test rooms. */
  key: TicketKey
  /** Signs what is asked of the rooms. */
  secret: string
}

function keyIn(text: string): TicketKey {
  let key: unknown
  try {
    key = JSON.parse(text)
  } catch {}
  const isPrivate =
    isObject(key) && isPublicX(key.x) && !!key.d && typeof key.kid === "string"
  if (isPrivate) return key as TicketKey
  // Without showing what came: it may be another secret put here by mistake.
  throw new Problem(
    "SMOKE_KEY is not a private key in JSON, with the `kid` that the relay knows",
  )
}

/** The ones in the environment, as in CI, or null if none is there. */
export function smokeKeysFrom(env: Env): SmokeKeys | null {
  const { SMOKE_KEY: key, INTERNAL_SECRET: secret } = env
  if (!key && !secret) return null
  if (!key)
    throw new Problem(
      "missing SMOKE_KEY: the private key that signs the tickets of the smoke test. One with only `test` in its `kinds` opens nothing else",
    )
  if (!secret)
    throw new Problem(
      "missing INTERNAL_SECRET: the smoke test asks the rooms, and they only answer a call signed with it",
    )
  return { key: keyIn(key), secret }
}
