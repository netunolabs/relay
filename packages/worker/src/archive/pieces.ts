import { fromBase64, type Snapshot, toBase64 } from "@netunolabs/relay-contract"

// Fits in a SQLite row. And 4 characters are 3 bytes: each piece has its own base64, and they join
// without decoding the whole snapshot.
const PIECE_CHARS = 1_333_332

/** The last snapshot of the doc, in pieces. */
export class Pieces {
  private readonly sql: SqlStorage

  constructor(sql: SqlStorage) {
    this.sql = sql
  }

  /** The entry it goes up to, or zero without a snapshot. */
  get upto(): number {
    const first = "SELECT upto FROM snapshot WHERE part = 0"
    const [row] = this.sql.exec<{ upto: number }>(first).toArray()
    return row?.upto ?? 0
  }

  save({ upto, editor, data }: Snapshot) {
    this.clear()
    const count = Math.max(1, Math.ceil(data.length / PIECE_CHARS))
    for (let part = 0; part < count; part++) {
      const from = part * PIECE_CHARS
      this.sql.exec(
        "INSERT INTO snapshot (part, upto, editor, data) VALUES (?, ?, ?, ?)",
        part,
        upto,
        editor,
        fromBase64(data.slice(from, from + PIECE_CHARS)).buffer,
      )
    }
  }

  read(): Snapshot | null {
    let found: Omit<Snapshot, "data"> | null = null
    let data = ""
    const rows = this.sql.exec<{
      upto: number
      editor: number
      data: ArrayBuffer
    }>("SELECT upto, editor, data FROM snapshot ORDER BY part")
    for (const row of rows) {
      found ??= { upto: row.upto, editor: row.editor }
      data += toBase64(new Uint8Array(row.data))
    }
    return found && { ...found, data }
  }

  clear() {
    this.sql.exec("DELETE FROM snapshot")
  }
}
