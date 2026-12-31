import { personOf } from "@netunolabs/relay-contract"
import type { Author } from "../room/log.ts"

const DAY = 86_400_000

/** Whose each clientID is. The first to write with one keeps it forever. */
export class Clients {
  private readonly sql: SqlStorage

  constructor(sql: SqlStorage) {
    this.sql = sql
  }

  ownerOf(client: number): string | null {
    const [row] = this.sql
      .exec<{ actor: string }>(
        "SELECT actor FROM clients WHERE client = ?",
        client,
      )
      .toArray()
    return row?.actor ?? null
  }

  ownedBy(actor: string): number | null {
    const [row] = this.sql
      .exec<{ client: number }>(
        "SELECT client FROM clients WHERE person = ? ORDER BY at LIMIT 1",
        actor,
      )
      .toArray()
    return row?.client ?? null
  }

  // The API does not say when each one was created: without a time, the old ones do not count as
  // today's.
  bind(client: number, author: Author, at = 0) {
    const { sub } = author
    this.sql.exec(
      "INSERT INTO clients (client, actor, person, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
      client,
      sub,
      personOf(author),
      at,
    )
  }

  /** How many this person already created today, counting those of their agents. */
  today(person: string): number {
    const since = Math.floor(Date.now() / DAY) * DAY
    return this.sql
      .exec<{ n: number }>(
        "SELECT count(*) AS n FROM clients WHERE person = ? AND at >= ?",
        person,
        since,
      )
      .one().n
  }
}
