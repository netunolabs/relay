import { existsSync } from "node:fs"
import {
  type Cell,
  MAX_SQL_ROWS,
  type Shelf,
  SQL_MS,
  type SqlAnswer,
  type SqlAsk,
  type TableRow,
} from "../protocol.ts"
import { badRequest, notFound, Refused } from "../refused.ts"
import { type Reader, type Result, TooSlow } from "./reader.ts"
import type { Kind, Shelves } from "./shelves.ts"

const MAX_TABLES = 10_000
/** The ones that start with `_cf_` belong to `workerd` itself. */
const COLUMNS = `
  SELECT t.name, c.name, c.type, c.pk
  FROM sqlite_schema t, pragma_table_info(t.name) c
  WHERE t.type = 'table' AND t.name NOT GLOB 'sqlite_*' AND t.name NOT GLOB '_cf_*'
  ORDER BY t.name, c.cid`

const KIND: Record<Shelf, Kind> = { room: "Room", archive: "Archive" }

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`

/** What comes before the first statement: spaces and comments. */
const BLANK = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/

function need(query: string): string {
  const bare = query.replace(BLANK, "")
  if (!bare) throw badRequest("missing query")
  if (/^(select|with)\b/i.test(bare)) return bare
  throw badRequest("this is read-only: start the query with SELECT")
}

type Read = Extract<Result, { rows: Cell[][] }>

/** The SQL of a room's disk, read-only and without going through the room. */
export class Queries {
  private readonly shelves: Shelves
  private readonly reader: Reader

  constructor(shelves: Shelves, reader: Reader) {
    this.shelves = shelves
    this.reader = reader
  }

  async tables(room: string, of: Shelf): Promise<TableRow[]> {
    const file = this.fileOf(room, of)
    const [columns] = await this.read(file, [COLUMNS], MAX_TABLES)
    const tables = new Map<string, TableRow>()
    for (const [table, name, type, key] of columns?.rows ?? []) {
      const row = tables.get(`${table}`) ?? {
        ...{ name: `${table}`, columns: [], rows: 0 },
      }
      row.columns.push({ name: `${name}`, type: `${type}`, isKey: key !== 0 })
      tables.set(row.name, row)
    }
    const all = [...tables.values()]
    const counts = all.map(({ name }) => `SELECT count(*) FROM ${quoted(name)}`)
    const answers = counts.length ? await this.read(file, counts, 1) : []
    return all.map((row, i) => ({
      ...row,
      rows: Number(answers[i]?.rows[0]?.[0] ?? 0),
    }))
  }

  async run({ room, of, query }: SqlAsk): Promise<SqlAnswer> {
    const bare = need(query)
    const began = performance.now()
    const file = this.fileOf(room, of)
    const [read] = await this.read(file, [bare], MAX_SQL_ROWS)
    const ms = Math.round((performance.now() - began) * 10) / 10
    const { columns = [], rows = [], isCut = false } = read ?? {}
    return { columns, rows, isCut, ms }
  }

  private fileOf(room: string, of: Shelf): string {
    const file = this.shelves.fileOf(KIND[of], room)
    if (existsSync(file)) return file
    throw notFound(
      of === "room"
        ? `room ${room} has no disk on this computer`
        : `room ${room} has no archive: it only exists in embedded mode, after the first delivery`,
    )
  }

  private async read(
    file: string,
    statements: string[],
    most: number,
  ): Promise<Read[]> {
    const [answer] = await this.reader
      .read([{ file, statements, most }], SQL_MS)
      .catch((e) => {
        if (!(e instanceof TooSlow)) throw e
        throw new Refused(
          ...([408, "too_slow"] as const),
          `the query went over ${SQL_MS / 1_000} s, and was cut`,
        )
      })
    const error = answer?.error
    if (!answer || error !== undefined) throw badRequest(`SQLite: ${error}`)
    return answer.results.map((result) => {
      if (result.error === undefined) return result
      throw badRequest(`SQLite: ${result.error}`)
    })
  }
}
