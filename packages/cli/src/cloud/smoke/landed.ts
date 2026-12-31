import { RelayError } from "@netunolabs/relay-server"
import { isWorkersDev } from "../../config.ts"
import { type Live, liveAt } from "../live.ts"
import { officeOf, type Target } from "./guest.ts"
import { CALM_MS, type Patience, steady } from "./steady.ts"

const DOMAIN_MS = 120_000
// A new `workers.dev` URL can take 2 min to exist.
const WORKERS_DEV_MS = 240_000
/** With no version to wait for, only what the network lost is tried again. */
const NOW_MS = 10_000
const NEW_ADDRESS =
  "A new workers.dev URL takes up to 2 minutes to exist: run it again in a while"
const CLOSED =
  "the relay refuses the test rooms (disabled), and netuno-relay.json leaves them open"

function patienceFor({ url, version }: Target): Patience {
  if (!version) return { calm: 0, limit: NOW_MS }
  const { protocol, hostname } = new URL(url)
  return {
    calm: protocol === "https:" ? CALM_MS : 0,
    limit: isWorkersDev(hostname) ? WORKERS_DEV_MS : DOMAIN_MS,
  }
}

/**
 * Waits for the version to be live at the door and in the rooms that start now. Returns one of
 * these rooms, or null if this relay does not open the test ones.
 */
export async function landed(target: Target, patience: Patience = {}) {
  const { url, version, config } = target
  const isNew = isWorkersDev(new URL(url).hostname)
  const relay = officeOf(target)
  const wrong = (got: string) => (!version || got === version ? null : got)
  const found: { live: Live; room: string | null } = {
    live: { version: "", release: "", mode: "", flaw: null },
    room: null,
  }
  const door = async () => {
    const live = await liveAt(url)
    if (typeof live === "string")
      return isNew && live.endsWith("(404)") ? `${live}. ${NEW_ADDRESS}` : live
    found.live = live
    return wrong(live.version)
  }
  // A room that starts on the old code can stay on it for minutes: each attempt is another room.
  const birth = async () => {
    const born = `test:${crypto.randomUUID()}`
    try {
      const { version } = await relay
        .room(born)
        .ask<{ version: string }>("info")
      found.room = born
      return wrong(version)
    } catch (e) {
      if (!(e instanceof RelayError) || e.code !== "disabled") throw e
      found.room = null
      return config && config.testRooms !== false ? CLOSED : null
    }
  }
  const waits = { ...patienceFor(target), ...patience }
  const which = version ? `version ${version}` : "an answer from the relay"
  // Waits for both even if one fails: the other one would go on asking after the end.
  const ends = await Promise.allSettled([
    steady(`${which} at the door`, door, waits),
    steady(`${which} in the rooms`, birth, waits),
  ])
  const failed = ends.find((end) => end.status === "rejected")
  if (failed) throw failed.reason
  return found
}
