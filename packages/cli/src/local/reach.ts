import { ANSWER_MS } from "@netunolabs/relay-contract"
import { CUT, type Forwarded } from "./forward.ts"
import type { Leg, Outgoing } from "./outbound.ts"
import { Recent } from "./recent.ts"

const WHO: Record<Leg, string> = {
  api: "the API",
  agent: "the agent",
  cloudflare: "Cloudflare",
  nobody: "",
}

/** All it takes to know about a call to say that it failed. */
type Called = Pick<Outgoing, "leg" | "address">

const ROOM = /\/rooms\/[^/]+\//
/** The time limit of the room, with slack: the room counts it from before the request gets here. */
const PATIENCE_MS = ANSWER_MS - 1_000
/** What is down fails at every URL at once. */
const EVERYWHERE = "*"

const isDown = ({ failure }: Forwarded): boolean =>
  failure !== undefined && failure !== CUT

/** What is wrong in an answer that the developer has to fix, or null. */
function troubleIn({ leg, address }: Called, forwarded: Forwarded) {
  const who = WHO[leg]
  const [at = ""] = address.replace(ROOM, "/rooms/…/").split("?")
  if (leg === "nobody")
    return `the Worker tried to call ${at}, which is not the API or the agent: the request did not leave this computer`
  if (forwarded.failure === CUT)
    return `${who} did not answer in time at ${at}, and the room gave up`
  if (forwarded.failure !== undefined)
    return `${who} does not answer at ${at.split("/")[0]}: ${forwarded.failure}`
  const { status, type } = forwarded
  if (status === 401)
    return `${who} refused the signature (401): is its RELAY_CALLBACK_SECRET the one from \`relay env\`?`
  if (status >= 300 && status < 400)
    return `${who} redirects ${at} (${status}), and the relay does not follow redirects: is the URL right?`
  if (status === 426)
    return `${who} speaks another version of the protocol (426)`
  // A 404 from the handler comes in JSON and means something else: the block was deleted.
  if (status === 404 && !type.includes("json"))
    return `there is no relay handler at ${at} (404): is the URL right?`
  return status >= 500 ? `${who} answered ${status} at ${at}` : null
}

/** Says when the API or the agent fails, and when everything that was failing is back. */
export class Reach {
  private readonly recent = new Recent()
  private readonly failing = new Map<Leg, Set<string>>()

  news(outgoing: Called, forwarded: Forwarded, ms: number): string | null {
    const { leg, address } = outgoing
    // Whoever stops an answer midway also hangs up, and a room that crashed hangs up before the limit.
    const isTheirs = ms < PATIENCE_MS || address.endsWith("/turn")
    if (forwarded.failure === CUT && isTheirs) return null
    const failing = this.failing.get(leg) ?? new Set()
    this.failing.set(leg, failing)
    const isUpAgain = !isDown(forwarded) && failing.delete(EVERYWHERE)
    const trouble = troubleIn(outgoing, forwarded)
    if (trouble) {
      // What comes back after going down is a new process: what failed before may never be asked again.
      if (isDown(forwarded)) failing.clear()
      failing.add(isDown(forwarded) ? EVERYWHERE : address)
      return this.recent.isNew(trouble) ? trouble : null
    }
    const isBack = failing.delete(address) || isUpAgain
    if (!isBack || failing.size) return null
    this.recent.forget()
    return `${WHO[leg]} answers again`
  }
}
