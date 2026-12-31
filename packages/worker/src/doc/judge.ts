import {
  type EditRefusal,
  type Identity,
  personOf,
} from "@netunolabs/relay-contract"
import type { Telemetry } from "../telemetry.ts"
import { type Change, newsOf, writersOf } from "./change.ts"
import type { Clients } from "./clients.ts"
import type { Limits } from "./limits.ts"
import type { Page } from "./page.ts"
import { isShaped, isWhole, namesIn } from "./shape.ts"

/** What the edit brings, for whoever saves it. */
export interface Pass {
  flaw: null
  /** The clientIDs that show up for the first time. */
  fresh: number[]
  /** Only what the document did not have yet. */
  change: Change
}

interface Parts {
  limits: () => Limits
  clients: Clients
  telemetry: Telemetry
  dayIsFull: (bytes: number) => boolean
}

/** Checks a whole edit before it touches the document. */
export class Judge {
  private readonly warned = new Set<string>()
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  /** With `inPart`, it may count on characters the page does not have. */
  check(
    page: Page,
    who: Identity,
    whole: Change,
    inPart = false,
  ): Pass | { flaw: EditRefusal } {
    const { clients, dayIsFull } = this.parts
    const { doc } = page
    if (!isShaped(whole)) return { flaw: "shape" }
    const change = newsOf(doc, whole)
    if (!this.hasRoomFor(page, change)) return { flaw: "shape" }
    if (!inPart && !isWhole(doc, change)) return { flaw: "gap" }
    const writers = writersOf(change)
    if (this.isCrowd(who, writers.length)) return { flaw: "clients" }
    const owners = writers.map((client) => clients.ownerOf(client))
    if (owners.some((owner) => owner && owner !== who.sub))
      return { flaw: "conflict" }
    const fresh = writers.filter((_, i) => !owners[i])
    if (fresh.length && this.isCrowd(who, fresh.length, this.today(who)))
      return { flaw: "clients" }
    if (writers.length && dayIsFull(0)) return { flaw: "day" }
    return { flaw: null, fresh, change }
  }

  // An edit that only changes what exists passes, even in a doc that came from the API with too
  // many fields.
  private hasRoomFor(page: Page, change: Change): boolean {
    const born = namesIn(change).filter((name) => page.isBlank(name))
    if (!born.length) return true
    const { share } = page.doc
    const names = new Set(born.filter((name) => !share.has(name)))
    const isFull = share.size + names.size > this.parts.limits().names
    return !(names.size && isFull) && page.hasRoomFor(born)
  }

  private today(who: Identity): number {
    return this.parts.clients.today(personOf(who))
  }

  // The first test does not touch the database: a single message can bring tens of thousands.
  private isCrowd(who: Identity, fresh: number, today = 0): boolean {
    const { limits, telemetry } = this.parts
    if (today + fresh <= limits().clientsPerDay) return false
    const actor = personOf(who)
    const key = `${actor} ${new Date().getUTCDate()}`
    // Someone who insists would repeat the line, and it would hide another room's error.
    if (!this.warned.has(key))
      telemetry.error("too-many-clients", { actor, fresh, today })
    this.warned.add(key)
    return true
  }
}
