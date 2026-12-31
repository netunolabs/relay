import type { RelayConfig } from "../config.ts"
import { askKeys, caughtUp, type Known } from "./catch-up.ts"
import { type Live, liveAt } from "./live.ts"
import { type Saved, save, savedIn } from "./saved.ts"

/** What was learned about the live relay, and the folder after that. */
export interface Learned {
  saved: Saved
  known: Known
  /** The last URL to be tried. Null if this folder knows none. */
  url: string | null
  /** Who is there, or why it is not known. */
  live: Live | string | null
}

/**
 * Asks the live relay which keys it accepts, and saves in this folder only what it taught.
 * Null if the folder has no keys.
 */
export async function learnIn(
  root: string,
  config: Partial<RelayConfig>,
): Promise<Learned | null> {
  const saved = savedIn(root)
  if (!saved) return null
  let found: Omit<Learned, "saved"> = {
    ...{ url: null, live: null },
    known: { is: "unknown", why: "this folder does not know its URL" },
  }
  // The one from the last deploy goes first: a new `url` may not reach the same relay yet.
  const places = [saved.url, config.url].flatMap((url) =>
    url ? new URL(url).origin : [],
  )
  for (const url of new Set(places)) {
    const live = await liveAt(url)
    const known: Known =
      typeof live === "string"
        ? { is: "unknown", why: live }
        : await askKeys(url, saved.secret)
    found = { url, live, known }
    if (typeof live === "object") break
  }
  // Another command may have changed the file while the network answered.
  const now = savedIn(root) ?? saved
  if (found.known.is !== "known") return { ...found, saved: now }
  const next = caughtUp(now, found.known.kids)
  if (JSON.stringify(next) !== JSON.stringify(now)) save(root, next)
  return { ...found, saved: next }
}
