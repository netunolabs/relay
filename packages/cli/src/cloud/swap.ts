import { randomBytes } from "node:crypto"
import { newKey } from "@netunolabs/relay-contract/keys"
import type { TicketKey } from "@netunolabs/relay-contract/ticket"
import { Problem } from "../problem.ts"
import type { AppKey, Saved } from "./saved.ts"

const MINUTE = 60_000
/** Until no room still runs the code that refuses the new key. */
const SPREAD_MS = 10 * MINUTE
/** Until every connection has renewed with a ticket of the new key. */
const RENEW_MS = 75 * MINUTE

/** Where the folder is in the swap, and what is left before the next step. */
export type Step =
  /** There is no swap. */
  | { at: "still" }
  /** The new one is not deployed yet. */
  | { at: "deploy" }
  /** The new one is accepted, but not in every room yet. */
  | { at: "spread"; until: number }
  /** The app can already sign with the new one. */
  | { at: "switch" }
  /** The app signs with the new one, and some people entered with the old one. */
  | { at: "renew"; until: number }
  | { at: "drop" }

export function stepOf({ keys: [, fresh] }: Saved, now = Date.now()): Step {
  if (!fresh) return { at: "still" }
  if (fresh.landed === undefined) return { at: "deploy" }
  const spread = fresh.landed + SPREAD_MS
  if (now < spread) return { at: "spread", until: spread }
  if (fresh.shown === undefined) return { at: "switch" }
  const renewed = fresh.shown + RENEW_MS
  return now < renewed ? { at: "renew", until: renewed } : { at: "drop" }
}

/** The one that the app's server must sign with now. */
export function currentOf(saved: Saved, now = Date.now()): AppKey {
  const [old, fresh] = saved.keys
  const { at } = stepOf(saved, now)
  return fresh && (at === "switch" || at === "renew" || at === "drop")
    ? fresh
    : old
}

const today = () => new Date().toISOString().slice(0, 10)

/** A name that says when the key was made, and that no other key has. */
const newKid = () => `${today()}-${randomBytes(3).toString("hex")}`

export async function freshKey(): Promise<AppKey> {
  return { jwk: (await newKey(newKid())).privateJwk }
}

/** The name of the first smoke key and, in `keys drop`, of whichever is in use. */
export const SMOKE = "smoke"

/** Puts another smoke key in the place of this one. By the name, we know which of the two is live. */
export async function withNewSmoke(saved: Saved): Promise<Saved> {
  const { privateJwk: smoke } = await newKey(`${SMOKE}-${newKid()}`)
  return { ...saved, smoke, dropped: [...saved.dropped, saved.smoke] }
}

/** Puts a new key next to the one in use. */
export async function withNew(saved: Saved): Promise<Saved> {
  const [old, fresh] = saved.keys
  if (fresh)
    throw new Problem(
      `a key swap is already under way, from ${old.jwk.kid} to ${fresh.jwk.kid}. See its step with \`npx @netunolabs/relay keys\``,
    )
  return { ...saved, keys: [old, await freshKey()] }
}

interface Drop {
  force?: boolean
  /** Why the folder may not know what is live, if that is so. */
  doubt?: string | null
  now?: number
}

/** Why dropping this key now may cut people off, or null. */
function harmIn(
  saved: Saved,
  isOld: boolean,
  { doubt, now = Date.now() }: Drop,
): string | null {
  const [, fresh] = saved.keys
  if (!isOld)
    return fresh?.shown === undefined
      ? null
      : "it was already shown, and the app may be signing with it"
  const step = stepOf(saved, now)
  switch (step.at) {
    case "deploy":
      return doubt
        ? `there is no way to tell whether the new one is accepted yet. ${doubt}`
        : "the live relay does not know the new one yet. Run `npx @netunolabs/relay deploy` first"
    case "spread":
      return `not every room accepts the new one yet. This takes up to ${minutesTo(step.until, now)}`
    case "switch":
      return "the app still signs with it. Change the key of the app first, to the one that `npx @netunolabs/relay keys show` prints"
    case "renew":
      return `people who entered with it may still be inside. If the app already signs with the new one, wait ${minutesTo(step.until, now)} more`
    default:
      return null
  }
}

export const minutesTo = (until: number, now = Date.now()): string => {
  const minutes = Math.max(1, Math.ceil((until - now) / MINUTE))
  return minutes === 1 ? "1 minute" : `${minutes} minutes`
}

/** Drops a key. With `force`, also one that still lets people in. */
export function without(saved: Saved, kid: string, drop: Drop = {}): Saved {
  const [old, fresh] = saved.keys
  const names = [old, fresh].flatMap((key) => key?.jwk.kid ?? [])
  if (!names.includes(kid))
    throw new Problem(
      `there is no key ${kid}. The ones here: ${[...names, saved.smoke.kid].join(", ")}`,
    )
  if (!fresh)
    throw new Problem(
      `${kid} is the only key, and nobody can enter without it. Create another one first, with \`npx @netunolabs/relay keys add\``,
    )
  const isOld = old.jwk.kid === kid
  const harm = harmIn(saved, isOld, drop)
  if (harm && !drop.force)
    throw new Problem(
      `dropping ${kid} now may cut people off: ${harm}. If it leaked, use --force`,
    )
  const [gone, kept] = isOld ? [old, fresh] : [fresh, old]
  // It may be live without this folder knowing: the CI may be the one that deploys.
  const isLive = isOld || !!(gone.landed ?? gone.sent) || !!drop.doubt
  return {
    ...saved,
    keys: [kept],
    dropped: isLive ? [...saved.dropped, gone.jwk] : saved.dropped,
  }
}

const isAmong =
  (keys: TicketKey[]) =>
  ({ kid, x }: TicketKey) =>
    keys.some((key) => key.kid === kid && key.x === x)

/** The keys of this folder, with the time marked on the ones that are among `these`. */
function markedIn(
  { keys: [old, fresh] }: Saved,
  these: TicketKey[],
  mark: "sent" | "landed",
  now: number,
): Saved["keys"] {
  const isOne = isAmong(these)
  const marked = (key: AppKey): AppKey =>
    isOne(key.jwk) ? { ...key, [mark]: key[mark] ?? now } : key
  return fresh ? [marked(old), marked(fresh)] : [marked(old)]
}

/** Marks the keys about to be deployed: if the upload is lost, the Worker that shows up is this folder's. */
export const beforeDeploy = (
  saved: Saved,
  these: TicketKey[],
  now: number,
): Saved => ({ ...saved, keys: markedIn(saved, these, "sent", now) })

/** Undoes the `beforeDeploy` made at this time: nothing was deployed. */
export function neverSent(saved: Saved, at: number): Saved {
  const [old, fresh] = saved.keys
  const undone = ({ sent, ...key }: AppKey): AppKey =>
    sent === undefined || sent === at ? key : { ...key, sent }
  return {
    ...saved,
    keys: fresh ? [undone(old), undone(fresh)] : [undone(old)],
  }
}

/** Marks the keys that this deploy made live, and forgets the ones that it removed. */
export const afterDeploy = (
  saved: Saved,
  live: TicketKey[],
  now = Date.now(),
): Saved => ({
  ...saved,
  keys: markedIn(saved, live, "landed", now),
  dropped: saved.dropped.filter(isAmong(live)),
})
