import { Kicks } from "./kicks.ts"

/** What the room remembers to say no: the ids already used and who was kicked recently. */
export class Gate extends Kicks {
  override create() {
    super.create()
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS used (id TEXT PRIMARY KEY, until INTEGER NOT NULL) WITHOUT ROWID",
    )
  }

  // Expired is the same as absent: the sweep runs every minute, and the old row must not turn away
  // the new one.
  spend(id: string, until: number): boolean {
    const spent =
      "INSERT INTO used (id, until) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET until = excluded.until WHERE used.until <= ? RETURNING id"
    return this.sql.exec(spent, id, until, Date.now()).toArray().length > 0
  }

  isSpent(id: string): boolean {
    const found = "SELECT 1 FROM used WHERE id = ? AND until > ?"
    return this.sql.exec(found, id, Date.now()).toArray().length > 0
  }

  // Deleting the room does not forget who spent a ticket or who was kicked: both could open the
  // room created next.
  carry(): () => void {
    this.prune()
    const used = this.sql.exec<{ id: string; until: number }>(
      "SELECT id, until FROM used",
    )
    const kicks = this.sql.exec<{ who: string; at: number }>(
      "SELECT who, at FROM kicks",
    )
    const [ids, names] = [used.toArray(), kicks.toArray()]
    return () => {
      this.create()
      for (const { id, until } of ids) this.spend(id, until)
      for (const { who, at } of names) this.kick([who], at)
    }
  }

  // Forgetting sooner would let an old ticket, or a spent one, open the door again.
  heldUntil(): number {
    const { until } = this.sql
      .exec<{ until: number | null }>("SELECT max(until) AS until FROM used")
      .one()
    return Math.max(this.kicksHeldUntil(), until ?? 0)
  }

  override prune(now = Date.now()) {
    super.prune(now)
    this.sql.exec("DELETE FROM used WHERE until < ?", now)
  }
}
