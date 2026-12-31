import { isObject } from "@netunolabs/relay-contract"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { partsOf } from "./keys.ts"
import type { AppKey, Saved } from "./saved.ts"

const ANSWER_MS = 10_000
/** A call is valid for 60 s: with a clock far off, it may be refused only because of the time. */
const CLOCK_MS = 30_000

/** What the live relay says about the keys it accepts. */
export type Known =
  /** Their names, and the URL that the tickets are made for, if it has one. */
  | { is: "known"; kids: string[]; url: string | null }
  /** It knows no secret of this folder. */
  | { is: "stranger" }
  | { is: "unknown"; why: string }

const unknown = (why: string): Known => ({ is: "unknown", why })

/** How far this computer's clock is from the clock of whoever answered, or null if it is not. */
function clockFlaw(said: string | null): string | null {
  const off = Date.now() - Date.parse(said ?? "")
  if (Number.isNaN(off))
    return "it refused the secret of this folder. A wrong clock on this computer also causes this, and the relay did not say its time"
  if (Math.abs(off) <= CLOCK_MS) return null
  const seconds = Math.round(Math.abs(off) / 1_000)
  const gap =
    seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} minutes`
  return `the clock of this computer is ${gap} ${off > 0 ? "ahead" : "behind"}`
}

const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((one) => typeof one === "string")

/** What it says to a caller that signs with this secret, or null if it does not know it. */
async function askWith(
  url: string,
  secret: string,
  signal: AbortSignal,
): Promise<Known | null> {
  const to = new URL("/internal/keys", url).href
  const body = "{}"
  const headers = await signedHeaders(secret, "POST", to, body)
  const init = { method: "POST", redirect: "manual" } as const
  const res = await fetch(to, { ...init, headers, body, signal })
  const answer: unknown = await res.json().catch(() => null)
  if (!isObject(answer))
    return unknown(`what answered is not a relay (${res.status})`)
  const { keys, url: said, code, name } = answer
  if (res.ok && isTexts(keys))
    return { is: "known", kids: keys, url: said ? `${said}` : null }
  switch (code) {
    case "unauthenticated": {
      const flaw = clockFlaw(res.headers.get("date"))
      return flaw ? unknown(flaw) : null
    }
    case "not_found":
      return unknown("its version does not answer this yet")
    case "misconfigured":
      return unknown(`its ${name} is missing or invalid`)
    default:
      return unknown(`it answered ${code ?? res.status}`)
  }
}

/** Asks the live relay which keys it accepts. Tries each secret, and never throws. */
export async function askKeys(url: string, secrets: string): Promise<Known> {
  const signal = AbortSignal.timeout(ANSWER_MS)
  try {
    for (const secret of partsOf(secrets)) {
      const answer = await askWith(url, secret, signal)
      if (answer) return answer
    }
    return { is: "stranger" }
  } catch (e) {
    const { name, message, cause } = e as Error
    if (name === "TimeoutError")
      return unknown(`it did not answer in ${ANSWER_MS / 1_000} s`)
    return unknown((cause instanceof Error && cause.message) || message)
  }
}

/** Learns from the live relay what the CI deployed, and what a rollback removed. */
export function caughtUp(
  saved: Saved,
  kids: string[],
  now = Date.now(),
): Saved {
  const isLive = ({ kid }: { kid?: string }) => kids.includes(`${kid}`)
  // Not live, it is again a key that was never deployed: the waits of the swap start over.
  const learned = (key: AppKey): AppKey =>
    isLive(key.jwk) ? { ...key, landed: key.landed ?? now } : { jwk: key.jwk }
  const [old, fresh] = saved.keys
  return {
    ...saved,
    keys: fresh ? [learned(old), learned(fresh)] : [learned(old)],
    dropped: saved.dropped.filter(isLive),
  }
}
