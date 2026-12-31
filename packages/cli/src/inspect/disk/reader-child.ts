import { existsSync } from "node:fs"
import { DatabaseSync, type SQLOutputValue } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import type { Cell } from "../protocol.ts"
import type { Answer, Job, Result } from "./reader.ts"

const MAX_TEXT = 10_000
/** Fits a short message with its text, which comes after the ids. */
const PREVIEW_BYTES = 512
/** What can come after the statement. The last comment does not have to close. */
const TAIL = /[\s;]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g

function cellOf(value: SQLOutputValue): Cell {
  if (typeof value === "bigint") {
    const number = Number(value)
    return Number.isSafeInteger(number) ? number : String(value)
  }
  if (value instanceof Uint8Array)
    return {
      ...{ is: "blob", bytes: value.byteLength },
      hex: Buffer.from(value.subarray(0, PREVIEW_BYTES)).toString("hex"),
    }
  if (typeof value === "string" && value.length > MAX_TEXT)
    return {
      ...{ is: "text", chars: value.length },
      start: value.slice(0, MAX_TEXT),
    }
  return value
}

/**
 * Without a WAL, the room is not in memory and its file does not change: `immutable` reads it
 * with no locks or side files, which would make the room look awake.
 */
function open(file: string): DatabaseSync {
  if (existsSync(`${file}-wal`))
    return new DatabaseSync(file, { readOnly: true })
  const still = pathToFileURL(file)
  still.search = "immutable=1"
  return new DatabaseSync(still, { readOnly: true })
}

function resultOf(db: DatabaseSync, sql: string, most: number): Result {
  try {
    const statement = db.prepare(sql)
    // `prepare` only reads the first statement, and the rest would vanish without a warning.
    const rest = sql.slice(statement.sourceSQL.length).replaceAll(TAIL, "")
    if (rest) return { error: "one statement at a time" }
    statement.setReadBigInts(true)
    statement.setReturnArrays(true)
    const columns = statement.columns().map(({ name }) => name)
    const rows: Cell[][] = []
    const all = statement.iterate() as Iterable<unknown>
    for (const row of all as Iterable<SQLOutputValue[]>) {
      if (rows.length === most) return { columns, rows, isCut: true }
      rows.push(row.map(cellOf))
    }
    return { columns, rows, isCut: false }
  } catch (e) {
    return { error: e instanceof Error ? e.message : `${e}` }
  }
}

function answerTo({ file, statements, most }: Job): Answer {
  try {
    const db = open(file)
    try {
      return { results: statements.map((sql) => resultOf(db, sql, most)) }
    } finally {
      db.close()
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : `${e}` }
  }
}

/** Stuck in a query, this process does not see its parent die: another thread watches. */
const WATCH = `setInterval(() => {
  if (process.ppid !== ${process.ppid}) process.kill(process.pid, "SIGKILL")
}, 500)`

new Worker(WATCH, { eval: true }).unref()
process.on("message", (jobs: Job[]) => process.send?.(jobs.map(answerTo)))
