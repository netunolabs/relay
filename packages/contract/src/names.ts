/** The longest name that presence shows, in characters. */
export const MAX_NAME = 200
/** Who signs what the room itself writes. */
export const REALTIME = "system:realtime"

const ID = "[A-Za-z0-9_-]{1,64}"
// No slash and no space: the name goes in a path, and in keys that are split on a space.
const ROOM = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const PERSON = new RegExp(`^user:${ID}$`)
const AGENT = new RegExp(`^agent:${ID}$`)
const SYSTEM = new RegExp(`^system:${ID}$`)
const BARE = new RegExp(`^${ID}$`)
const WHO = new RegExp(`^(?:(?:user|agent|session):${ID}|\\*)$`)

const matches = (v: unknown, shape: RegExp): v is string =>
  typeof v === "string" && shape.test(v)

/** The name is free, and whoever uses the relay picks it. Only `test:` is taken, by the deploy check. */
export const isRoom = (v: unknown): v is string => matches(v, ROOM)
export const isPerson = (v: unknown): v is string => matches(v, PERSON)
export const isAgent = (v: unknown): v is string => matches(v, AGENT)
/** The app speaking for itself, without a person or an agent. */
export const isSystem = (v: unknown): v is string =>
  matches(v, SYSTEM) && v !== REALTIME
export const isId = (v: unknown): v is string => matches(v, BARE)
export const isWho = (v: unknown): v is string => matches(v, WHO)
/** The name of a doc field (`field`) or of a conversation, inside a room. */
export const isName = (v: unknown): v is string => matches(v, NAME)

/** What comes before the first `:`, if there is one. It is how a key opens only some rooms. */
export const kindOf = (room: string): string =>
  room.slice(0, Math.max(0, room.indexOf(":")))
const SESSION = "session:"
export const sessionOf = (sid: string): string => `${SESSION}${sid}`
export const isSession = (who: string): boolean => who.startsWith(SESSION)

export interface Identity {
  sub: string
  by?: string
  sid?: string
}

/** Who pays: an agent spends the limits of the person it acts for, not those of other people. */
export const personOf = ({ sub, by }: Identity): string => by ?? sub

/** Every name by which a kick reaches this connection. */
export const namesOf = ({ sub, by, sid }: Identity): string[] => [
  sub,
  ...(by ? [by] : []),
  ...(sid ? [sessionOf(sid)] : []),
]
