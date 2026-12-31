import {
  type Person as AnyPerson,
  type Here,
  type HereFrame,
  type InitFrame,
  isName,
  isObject,
  jsonChars,
  type Level,
  MAX_KIT_CHARS,
  MAX_STATE_CHARS,
  type PeopleFrame,
  type PresenceState,
  type Present,
  peopleOf as peopleIn,
  presentOf,
} from "@netunolabs/relay-contract"
import { restOf } from "./rest.ts"

export type { PresenceState }

/** What the client shares: where the cursor is, and in which conversation the person types. */
export interface Kit {
  cursor: unknown
  typing: string | null
}

/** Someone's connections, together. */
export interface Person<P = PresenceState> extends AnyPerson<P> {
  /** It is the person in this tab, here or in another one. */
  isMe: boolean
}

/** Who this tab is in the room, and what it shares. */
export interface Me<P = PresenceState> {
  /** `user:…` */
  id: string
  /** The room says it: null outside the room, like `level`. */
  name: string | null
  by?: string
  level: Level | null
  presence: P
}

/** Where an event came from. */
export interface EventInfo<P = PresenceState> {
  /** Null if it was the server, or someone this tab does not see any more, or not yet. */
  from: Person<P> | null
  isServer: boolean
}

/** What a connection shares under a key, and whose it is. */
export interface SharedValue<V = unknown> {
  /** The connection's id: the same person in two tabs counts twice. */
  id: string
  person: Omit<Person, "connections">
  value: NonNullable<V>
}

export interface Peer {
  /** Without the doc cursor: one that moves does not re-render whoever only shows the people. */
  present: Present
  kit: Kit
}

const NO_KIT: Kit = { cursor: null, typing: null }
const NOTHING = "null"
// Enough for a cursor to look alive. Without this pace, the room would close whoever passes the
// limit.
const GAP_MS = 80

// Another tab can share any JSON, also from a future version of the client.
function kitOf(v: unknown): Kit {
  if (!isObject(v)) return NO_KIT
  const { cursor = null, typing } = v
  return { cursor, typing: isName(typing) ? typing : null }
}

// What is shown is what goes on the wire: a date, for example, only becomes text there.
const wired = (state: PresenceState) =>
  JSON.parse(JSON.stringify(state)) as PresenceState

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const sameList = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

/**
 * Whether this fits in presence. The room does the same count, and closes whoever passes the limit.
 */
export const fits = (state: PresenceState) =>
  jsonChars(state) <= MAX_STATE_CHARS

/** The previous list, if nothing changed: this saves React a render. */
export const keep = <T>(before: readonly T[], after: readonly T[]) =>
  sameList(before, after) ? before : after

const samePerson = (a: Person, b: Person) =>
  a.name === b.name &&
  a.by === b.by &&
  a.isMe === b.isMe &&
  sameList(a.connections, b.connections)

/** Who is here, by person. What did not change is the same object as in `before`. */
export function peopleOf(
  peers: Iterable<Peer>,
  me: string | null,
  before: readonly Person[] = [],
): readonly Person[] {
  const old = new Map(before.map((p) => [p.id, p]))
  const all = [...peers].map(({ present }) => present)
  const after = peopleIn(all).map((person) => {
    const isMe = person.connections.some(({ id }) => id === me)
    const was = old.get(person.id)
    const now = { ...person, isMe }
    return was && samePerson(was, now) ? was : now
  })
  return keep(before, after)
}

/**
 * What other connections share under this key, without the empty ones. An unchanged one is the same
 * object as in `before`, even if another key changed.
 */
export function valuesAt<P, K extends keyof P>(
  { me, others }: { me: Me<P>; others: readonly Present<P>[] },
  key: K,
  before: readonly SharedValue<P[K]>[] = [],
): readonly SharedValue<P[K]>[] {
  const old = new Map(before.map((one) => [one.id, one]))
  const after: SharedValue<P[K]>[] = []
  for (const { person, connection } of others) {
    const { id, presence } = connection
    const value = presence[key]
    if (value === null || value === undefined) continue
    const was = old.get(id)
    const isSame =
      was?.person.name === person.name &&
      was.person.by === person.by &&
      (Object.is(was.value, value) || same(was.value, value))
    const now = { ...person, isMe: person.id === me.id }
    after.push(isSame ? was : { id, person: now, value })
  }
  return keep(before, after)
}

/**
 * Who is in the room, and what this tab shares. A change shows here at once; to the room it goes at
 * a steady pace, and the last value always goes out.
 */
export class Presence {
  /** Everyone, this connection too. */
  peers: ReadonlyMap<string, Peer> = new Map()
  /** The id of this connection. */
  me: string | null = null
  /** The ids this tab already had: the room takes a while to notice that a connection died. */
  private readonly past = new Set<string>()
  /** What is shared until the app shares something else. */
  private readonly initial: PresenceState
  private state: PresenceState
  private kit: Kit = NO_KIT
  private saidState = NOTHING
  private saidKit = NOTHING
  private saidAt = 0
  private saying: ReturnType<typeof setTimeout> | undefined
  private readonly send: (frame: string) => boolean
  private readonly onChange: () => void

  constructor(
    send: (frame: string) => boolean,
    onChange: () => void,
    initial: PresenceState = {},
  ) {
    this.send = send
    this.onChange = onChange
    this.initial = fits(initial) ? wired(initial) : {}
    this.state = this.initial
  }

  get mine(): PresenceState {
    return this.state
  }

  /** The conversation this tab types in. */
  get typing(): string | null {
    return this.kit.typing
  }

  apply(frame: InitFrame | PeopleFrame) {
    if (frame.t === "init") {
      this.me = frame.me
      this.past.add(frame.me)
    }
    const next = new Map(frame.t === "init" ? [] : this.peers)
    const changed = frame.t === "init" ? frame.people : frame.set
    for (const here of changed)
      if (here.id === this.me || !this.past.has(here.id))
        next.set(here.id, this.read(here))
    if (frame.t === "people") for (const id of frame.gone) next.delete(id)
    this.show(next)
  }

  /**
   * Merges at the top level, and says whether it fit. What did not fit is not sent, and the
   * previous state stays.
   */
  update(patch: PresenceState): boolean {
    const next = { ...this.mine, ...patch }
    if (!fits(next)) return false
    if (same(next, this.state)) return true
    this.state = wired(next)
    this.touched()
    return true
  }

  setKit(patch: Partial<Kit>) {
    const next = { ...this.kit, ...patch }
    if (same(next, this.kit) || jsonChars(next) > MAX_KIT_CHARS) return
    this.kit = next
    this.touched()
  }

  /** Sends now what was waiting. */
  flush() {
    clearTimeout(this.saying)
    this.saying = undefined
    const { frame, state, kit } = this.news()
    if (!frame || !this.send(JSON.stringify(frame))) return
    this.saidAt = Date.now()
    this.saidState = state
    this.saidKit = kit
  }

  /** For after each `init`: the new connection does not know what the old one shared. */
  announce() {
    this.saidState = this.saidKit = NOTHING
    this.flush()
  }

  /** Nobody else in sight. What this tab shares stays, for when it comes back. */
  clear() {
    clearTimeout(this.saying)
    this.saying = undefined
    this.me = null
    this.show(new Map())
  }

  /** It left for good: whoever opens it again starts from the initial state. */
  forget() {
    this.state = this.initial
    this.kit = NO_KIT
    this.clear()
  }

  private news(): { frame: HereFrame | null; state: string; kit: string } {
    const { cursor, typing } = this.kit
    const shown = Object.keys(this.state).length ? this.state : null
    const own = cursor === null && typing === null ? null : this.kit
    const state = JSON.stringify(shown)
    const kit = JSON.stringify(own)
    const frame: HereFrame = { t: "here" }
    if (state !== this.saidState) frame.state = shown
    if (kit !== this.saidKit) frame.kit = own
    const isNews = "state" in frame || "kit" in frame
    return { frame: isNews ? frame : null, state, kit }
  }

  private touched() {
    const own = this.peers.get(this.me ?? "")
    if (own) {
      const { person, connection } = own.present
      const shown = { presence: this.mine, typing: this.typing }
      const present = { person, connection: { ...connection, ...shown } }
      this.put(connection.id, { present, kit: this.kit })
    } else this.onChange()
    this.saying ??= setTimeout(() => this.flush(), restOf(this.saidAt, GAP_MS))
  }

  private put(id: string, next: Peer) {
    this.show(new Map(this.peers).set(id, this.kept(id, next)))
  }

  // What this tab shares counts at once: the room's echo may bring an older state.
  private read(here: Here) {
    const { mine, kit } = this
    const now = here.id === this.me ? { ...here, state: mine, kit } : here
    return this.kept(here.id, { present: presentOf(now), kit: kitOf(now.kit) })
  }

  /** The previous object, where nothing changed. */
  private kept(id: string, next: Peer): Peer {
    const known = this.peers.get(id)
    if (!known) return next
    const kit = same(known.kit, next.kit) ? known.kit : next.kit
    const present = same(known.present, next.present)
      ? known.present
      : next.present
    const isKept = present === known.present && kit === known.kit
    return isKept ? known : { present, kit }
  }

  private show(peers: ReadonlyMap<string, Peer>) {
    if (sameList([...this.peers.values()], [...peers.values()])) return
    this.peers = peers
    this.onChange()
  }
}
