import { randomUUID } from "node:crypto"
import type { Level } from "@netunolabs/relay-server"
import type pg from "pg"
import type { Access, Session } from "./access.ts"
import { NOW } from "./pg-sql.ts"

export class PgAccess implements Access {
  private readonly pool: pg.Pool

  constructor(pool: pg.Pool) {
    this.pool = pool
  }

  async now(): Promise<number> {
    const { rows } = await this.pool.query<{ now: number }>(
      `select ${NOW}::float8 as now`,
    )
    const [row] = rows
    if (!row) throw new Error("the database did not tell the time")
    return row.now
  }

  async signIn(person: string, name = person): Promise<string> {
    const session = randomUUID()
    await this.pool.query(
      "insert into sessions (id, person, name) values ($1, $2, $3)",
      [session, person, name],
    )
    return session
  }

  async signOut(session: string) {
    await this.pool.query("delete from sessions where id = $1", [session])
  }

  async who(session: string): Promise<Session | null> {
    const { rows } = await this.pool.query<Session>(
      "select person, name from sessions where id = $1",
      [session],
    )
    return rows[0] ?? null
  }

  async set(who: string, room: string, level: Level | null) {
    await this.pool.query(
      `insert into levels (who, room, level) values ($1, $2, $3)
       on conflict (who, room) do update set level = excluded.level`,
      [who, room, level],
    )
  }

  async levelOf(who: string, room: string): Promise<Level | null> {
    const { rows } = await this.pool.query<{ level: Level | null }>(
      "select level from levels where who = $1 and room = $2",
      [who, room],
    )
    return rows[0] ? rows[0].level : "write"
  }

  async note(session: string, room: string) {
    await this.pool.query(
      "insert into entered (session, room) values ($1, $2) on conflict do nothing",
      [session, room],
    )
  }

  async roomsOf(session: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ room: string }>(
      "select room from entered where session = $1",
      [session],
    )
    return rows.map(({ room }) => room)
  }
}
