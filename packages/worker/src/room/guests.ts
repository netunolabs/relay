import {
  type Here,
  isPresence,
  type PresenceCall,
} from "@netunolabs/relay-contract"
import type { Migration } from "./meta.ts"

const MAX_PER_PERSON = 20
const MAX_PER_ROOM = 50

export const GUEST_MIGRATIONS: readonly Migration[] = [
  (sql) => {
    sql.exec(
      "CREATE TABLE guests (who TEXT PRIMARY KEY, guest TEXT NOT NULL) WITHOUT ROWID",
    )
  },
]

/** What an agent shows about itself. */
export type Shown = Omit<PresenceCall, "ttlMs">

interface Guest extends Required<Shown> {
  id: string
  until: number
}

const keyOf = ({ actor, by }: Pick<PresenceCall, "actor" | "by">) =>
  `${actor} ${by}`

const hereOf = ({
  id,
  actor,
  by,
  name,
  level,
  presence,
  typing,
}: Guest): Here => ({
  ...{ id, actor, by, name, level },
  state: Object.keys(presence).length ? presence : null,
  kit: typing === null ? null : { cursor: null, typing },
})

/** The top-level keys are merged, and `null` removes one. */
const merged = (was: Record<string, unknown>, now: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries({ ...was, ...now }).filter(([, v]) => v !== null),
  )

/**
 * The agents the API shows in the room, without a connection: one per agent and person it acts
 * for. On disk, so that the room can sleep with them inside.
 */
export class Guests {
  // What expired stays until the sweep: whoever has it on screen still needs to see it leave.
  private readonly guests = new Map<string, Guest>()
  private readonly sql: SqlStorage
  private readonly announce: (id: string) => void

  constructor(sql: SqlStorage, announce: (id: string) => void) {
    this.sql = sql
    this.announce = announce
  }

  /** Comes back from disk, when the room wakes. */
  restore() {
    const saved = "SELECT who, guest FROM guests"
    for (const { who, guest } of this.sql.exec<{ who: string; guest: string }>(
      saved,
    ))
      this.guests.set(who, JSON.parse(guest))
  }

  list(): Here[] {
    return this.living().map(hereOf)
  }

  /** When the next one leaves, or `null`. */
  get nextAt(): number | null {
    const all = [...this.guests.values()].map((g) => g.until)
    return all.length ? Math.min(...all) : null
  }

  /** When the last one leaves. */
  get lastAt(): number {
    return Math.max(0, ...[...this.guests.values()].map((g) => g.until))
  }

  show({ ttlMs, ...shown }: PresenceCall) {
    return this.put(shown, Date.now() + ttlMs)
  }

  /**
   * An agent that edits through the API shows up on its own, and keeps its deadline and what it
   * already showed.
   */
  wrote(shown: Shown, ms: number) {
    const { until = 0 } = this.guests.get(keyOf(shown)) ?? {}
    const last = Math.max(until, Date.now() + ms)
    const next: Shown = { ...shown, level: "write" }
    // The edit already went in: if only what it shows does not fit, it shows up without that.
    if (this.put(next, last) === "too_big")
      this.put({ ...next, presence: {} }, last)
  }

  /** Removes an agent, and returns whether it was here. */
  hide(who: Pick<PresenceCall, "actor" | "by">): boolean {
    return this.drop(keyOf(who))
  }

  /** Shows an agent, or changes and renews what it showed. Returns why it did not fit. */
  private put(shown: Shown, until: number): "limited" | "too_big" | null {
    const key = keyOf(shown)
    const known = this.guests.get(key)
    const was = known && known.until > Date.now() ? known : null
    if (!was && this.isCrowded(shown.by)) return "limited"
    const presence = merged(was?.presence ?? {}, shown.presence ?? {})
    if (!isPresence(presence)) return "too_big"
    this.save(key, {
      ...{ level: "write", typing: null, ...was, ...shown, presence },
      id: known?.id ?? crypto.randomUUID().slice(0, 8),
      iat: Math.max(was?.iat ?? 0, shown.iat),
      until,
    })
    return null
  }

  /** Removes at once whoever was kicked, if their permission is from before the kick. */
  cut(expelled: Set<string>, at: number) {
    for (const [key, { actor, by, iat }] of this.guests) {
      const isNamed = ["*", actor, by].some((name) => expelled.has(name))
      if (isNamed && iat <= at) this.drop(key)
    }
  }

  prune(now = Date.now()) {
    for (const [key, { until }] of this.guests) if (until <= now) this.drop(key)
  }

  /** The room was deleted, and the disk is already empty. */
  forget() {
    this.guests.clear()
  }

  private living(now = Date.now()): Guest[] {
    return [...this.guests.values()].filter((g) => g.until > now)
  }

  private isCrowded(person: string): boolean {
    const all = this.living()
    const theirs = all.filter((g) => g.by === person)
    return all.length >= MAX_PER_ROOM || theirs.length >= MAX_PER_PERSON
  }

  private save(key: string, guest: Guest) {
    const newest =
      "INSERT INTO guests (who, guest) VALUES (?, ?) ON CONFLICT (who) DO UPDATE SET guest = excluded.guest"
    this.sql.exec(newest, key, JSON.stringify(guest))
    this.guests.set(key, guest)
    this.announce(guest.id)
  }

  private drop(key: string): boolean {
    const guest = this.guests.get(key)
    if (!guest) return false
    this.sql.exec("DELETE FROM guests WHERE who = ?", key)
    this.guests.delete(key)
    this.announce(guest.id)
    return true
  }
}
