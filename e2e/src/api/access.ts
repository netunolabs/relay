import type { Level } from "@netunolabs/relay-server"

export interface Session {
  person: string
  name: string
}

/** The person who asked, or the agent, may not write in this room. */
export class Denied extends Error {}

/** Who is signed in, and what each one may do. Default: `write`. */
export interface Access {
  /**
   * The time of the database, in ms. One clock only: the room compares the time of a ticket with
   * the time of a kick, and each copy of the API has its own.
   */
  now(): Promise<number>
  /** Opens a session and returns its id. */
  signIn(person: string, name?: string): Promise<string>
  signOut(session: string): Promise<void>
  who(session: string): Promise<Session | null>
  /** `null` takes the access away. Works for a person and for an agent. */
  set(who: string, room: string, level: Level | null): Promise<void>
  levelOf(who: string, room: string): Promise<Level | null>
  /** Notes that this session may be in this room: a kick goes through these. */
  note(session: string, room: string): Promise<void>
  roomsOf(session: string): Promise<string[]>
}

export type Levels = Pick<Access, "levelOf" | "now">

/** Whether all of them may write: an agent may only do what the person it acts for may do. */
export async function canWrite(
  access: Levels,
  room: string,
  ...all: string[]
): Promise<boolean> {
  const levels = await Promise.all(all.map((who) => access.levelOf(who, room)))
  return levels.every((level) => level === "write")
}

/** The `iat` of a write. The time comes before the read: whoever loses the level midway is refused. */
export async function permit(
  access: Levels,
  room: string,
  ...all: string[]
): Promise<number> {
  const iat = await access.now()
  if (!(await canWrite(access, room, ...all)))
    throw new Denied(all.join(" for "))
  return iat
}
