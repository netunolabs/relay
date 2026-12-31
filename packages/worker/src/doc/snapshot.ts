import type { Log } from "../room/log.ts"

const PARTS = ["state", "text", "sum"] as const

const blob = (b: Uint8Array) => b.slice().buffer as ArrayBuffer

/**
 * The local snapshot: the whole doc up to one entry, so that the room wakes without reading all
 * of them again.
 */
export class Snapshot {
  upto = 0
  private readonly sql: SqlStorage
  private readonly log: Log

  constructor(sql: SqlStorage, log: Log) {
    this.sql = sql
    this.log = log
  }

  restore() {
    const { upto } = this.sql
      .exec<{ upto: number | null }>("SELECT max(upto) AS upto FROM snapshot")
      .one()
    this.upto = upto ?? 0
  }

  // The caller changes the `upto` in memory after the transaction commits.
  save(
    upto: number,
    state: Uint8Array,
    text: Record<string, string> = {},
    sum = "",
  ) {
    const encoder = new TextEncoder()
    const data = {
      state,
      text: encoder.encode(JSON.stringify(text)),
      sum: encoder.encode(sum),
    }
    for (const part of PARTS)
      this.sql.exec(
        "INSERT OR REPLACE INTO snapshot (part, upto, data) VALUES (?, ?, ?)",
        part,
        upto,
        blob(data[part]),
      )
  }

  read(part: (typeof PARTS)[number]): Uint8Array | null {
    const [row] = this.sql
      .exec<{ data: ArrayBuffer }>(
        "SELECT data FROM snapshot WHERE part = ?",
        part,
      )
      .toArray()
    return row ? new Uint8Array(row.data) : null
  }

  /** The plain text of each field. */
  text(): Record<string, string> {
    const text = this.read("text")
    return text ? JSON.parse(new TextDecoder().decode(text)) : {}
  }

  /** Empty in a snapshot that came from the API. */
  sum(): string {
    return new TextDecoder().decode(this.read("sum") ?? new Uint8Array())
  }

  /** The snapshot and the edits after it, in the order that rebuilds the document. */
  *parts(): Generator<Uint8Array> {
    this.restore()
    const state = this.read("state")
    if (state) yield state
    yield* this.log.dataAfter(this.upto, "update")
  }
}
