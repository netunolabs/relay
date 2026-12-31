import { randomBytes } from "node:crypto"
import { type KeyPair, newKey } from "@netunolabs/relay-contract/keys"
import type { TicketKey } from "@netunolabs/relay-server"

/** The pace of the key swap. */
export interface Pace {
  /** Whether the deploys restart the rooms at once. A leaked key always does. */
  immediate: boolean
  /** Until no room runs the old code, which would refuse the new key. */
  rooms: number
  /** Until every connection has renewed itself, with a ticket of the new key. */
  renewal: number
}

/** Leaves the key of the API and these in the relay, and returns once they apply everywhere. */
export type Publish = (
  others: TicketKey[],
  immediate: boolean,
) => Promise<unknown>

export const newPair = (what: string): Promise<KeyPair> =>
  newKey(`${what}-${randomBytes(4).toString("hex")}`)

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/**
 * The swap of the ticket key, one step per function. The key of the API stays valid: stopping
 * midway drops nobody who uses it.
 */
export async function startSwap(
  publish: Publish,
  { immediate, rooms, renewal }: Pace,
) {
  const [old, fresh] = await Promise.all([newPair("old"), newPair("fresh")])
  await publish([old.publicJwk], immediate)
  return {
    old,
    fresh,
    publishFresh: () => publish([old.publicJwk, fresh.publicJwk], immediate),
    roomsCatchUp: () => wait(rooms),
    everyoneRenews: () => wait(renewal),
    retireOld: () => publish([fresh.publicJwk], immediate),
    /** The old one leaked: it goes now, without waiting for anyone to renew. */
    dropLeaked: () => publish([fresh.publicJwk], true),
  }
}
