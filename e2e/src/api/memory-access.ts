import { randomUUID } from "node:crypto"
import type { Level } from "@netunolabs/relay-server"
import type { Access, Session } from "./access.ts"

export class MemoryAccess implements Access {
  private readonly sessions = new Map<string, Session>()
  private readonly levels = new Map<string, Level | null>()
  private readonly entered = new Map<string, Set<string>>()

  async now(): Promise<number> {
    return Date.now()
  }

  async signIn(person: string, name = person): Promise<string> {
    const session = randomUUID()
    this.sessions.set(session, { person, name })
    return session
  }

  async signOut(session: string) {
    this.sessions.delete(session)
  }

  async who(session: string): Promise<Session | null> {
    return this.sessions.get(session) ?? null
  }

  async set(who: string, room: string, level: Level | null) {
    this.levels.set(`${who} ${room}`, level)
  }

  async levelOf(who: string, room: string): Promise<Level | null> {
    const level = this.levels.get(`${who} ${room}`)
    return level === undefined ? "write" : level
  }

  async note(session: string, room: string) {
    const rooms = this.entered.get(session) ?? new Set()
    this.entered.set(session, rooms.add(room))
  }

  async roomsOf(session: string): Promise<string[]> {
    return [...(this.entered.get(session) ?? [])]
  }
}
