import { stat } from "node:fs/promises"
import { DOC, isBlock, isRoom } from "@netunolabs/relay-contract"
import type { Cell, Heat, RoomRow } from "../protocol.ts"
import type { Names } from "./names.ts"
import type { Answer, Reader } from "./reader.ts"
import { type Book, idOf, type Kind, type Shelves } from "./shelves.ts"

const LOOK_MS = 10_000
const MAX_ROWS = 100_000
/** How many files the reader process opens in a single request. */
const AT_ONCE = 50

const SNAPSHOT = "SELECT total(length(data)) FROM snapshot"
/** The pages in use, as in the Worker's `databaseSize`. The size of the files would count the WAL. */
const SIZE = `
  SELECT (page_count - freelist_count) * page_size
  FROM pragma_page_count, pragma_freelist_count, pragma_page_size`
/** The last one of each is the size. */
const LOOKS: Record<Kind, string[]> = {
  Room: [
    "SELECT v FROM meta WHERE k = 'room'",
    // The number of the block sits above the 32 bits of the entry.
    "SELECT b.name, count(l.id), total(length(l.data)) FROM blocks b LEFT JOIN log l ON l.id > (b.n << 32) AND l.id < ((b.n + 1) << 32) GROUP BY b.n ORDER BY b.n",
    SNAPSHOT,
    SIZE,
  ],
  Archive: [
    "SELECT block, count(*), total(length(data)) FROM lines GROUP BY block",
    SNAPSHOT,
    SIZE,
  ],
  Person: ["SELECT room FROM rooms"],
}

type Rows = Cell[][] | null

interface Seen {
  mark: string
  /** What each query brought. Null if the table does not exist. */
  looks: Rows[]
}

type Blocks = RoomRow["blocks"]

const looksIn = (answer: Answer): Rows[] | null =>
  answer.error === undefined
    ? answer.results.map((look) =>
        look.error === undefined ? look.rows : null,
      )
    : null

/** Adds the doc's snapshot to its entries. */
function blocksIn(lines: Rows, snapshot: Rows): Blocks {
  const extra = Number(snapshot?.[0]?.[0] ?? 0)
  const blocks = (lines ?? []).flatMap(([block, count, bytes]) =>
    isBlock(block)
      ? [{ block, lines: Number(count), bytes: Number(bytes) }]
      : [],
  )
  const doc = blocks.find(({ block }) => block === DOC)
  if (doc) doc.bytes += extra
  else if (extra) blocks.unshift({ block: DOC, lines: 0, bytes: extra })
  return blocks
}

/** The blocks of the room, and the ones that only the archive has: a room only loads what someone opens. */
const withKept = (own: Blocks, kept: Blocks): Blocks => [
  ...own,
  ...kept.filter(({ block }) => !own.some((one) => one.block === block)),
]

/** The rooms on this computer's disk. It reads the files, and wakes no room. */
export class Rooms {
  private readonly shelves: Shelves
  private readonly reader: Reader
  /** Written for each `workerd` that starts. */
  private readonly birth: string
  private readonly names: Names
  private readonly seen = new Map<string, Seen>()

  constructor(shelves: Shelves, reader: Reader, birth: string, names: Names) {
    this.shelves = shelves
    this.reader = reader
    this.birth = birth
    this.names = names
  }

  /** Changes when the disk of any room changes. */
  async mark(): Promise<string> {
    const all = await Promise.all([
      this.shelves.list("Room"),
      this.shelves.list("Archive"),
    ])
    return all.flatMap((books) => books.map(({ mark }) => mark)).join("|")
  }

  async has(room: string): Promise<boolean> {
    const file = this.shelves.fileOf("Room", room)
    return (await stat(file).catch(() => null)) !== null
  }

  /** How much each block takes on the room's disk. */
  async blocksOf(room: string): Promise<Blocks> {
    const id = idOf("Room", room)
    const books = await this.shelves.list("Room")
    const mine = books.filter((book) => book.id === id)
    await this.look("Room", mine)
    return this.blocksIn(id)
  }

  async list(connections: Map<string, number>): Promise<RoomRow[]> {
    const { shelves } = this
    const [rooms, archives, people] = await Promise.all([
      shelves.list("Room"),
      shelves.list("Archive"),
      shelves.list("Person"),
    ])
    await this.look("Room", rooms)
    await this.look("Archive", archives)
    for (const { id } of rooms) {
      const room = this.nameOf(id)
      if (room) this.names.meet(room, id)
    }
    if (rooms.some(({ id }) => !this.nameOf(id))) await this.learn(people)
    this.prune([...rooms, ...archives, ...people])
    const born = await stat(this.birth).catch(() => null)
    const unmatched = new Map(archives.map((book) => [book.id, book]))
    const rows = rooms.flatMap((book) => {
      const room = this.nameOf(book.id)
      const archive = unmatched.get(room ? idOf("Archive", room) : "") ?? null
      if (archive) unmatched.delete(archive.id)
      const count = connections.get(room) ?? 0
      const row = this.row(book, room, archive, count, born?.mtimeMs ?? 0)
      const isEmpty = row.heat === "cold" && !row.blocks.length && !count
      return isEmpty && !room ? [] : [row]
    })
    for (const archive of unmatched.values()) {
      const row = this.row(null, "", archive, 0, 0)
      if (row.blocks.length) rows.push(row)
    }
    return rows.sort((a, b) => (a.room < b.room ? -1 : 1))
  }

  private row(
    book: Book | null,
    room: string,
    archive: Book | null,
    connections: number,
    born: number,
  ): RoomRow {
    const id = book?.id ?? archive?.id ?? ""
    // A room that went cold deletes its own tables, and the file stays.
    const isAlive = book !== null && this.seen.get(id)?.looks[0]?.length === 1
    // A WAL older than `workerd` is from one that died without closing anything.
    const isHot = (book?.walAt ?? -1) >= born
    const heat: Heat = !isAlive ? "cold" : isHot ? "hot" : "asleep"
    const blocks = withKept(
      isAlive ? this.blocksIn(id) : [],
      this.keptIn(archive),
    )
    return {
      ...{ room, heat, connections, blocks, bytes: this.sizeOf(book) },
      archiveBytes: archive && this.sizeOf(archive),
      at: Math.round(Math.max(book?.at ?? 0, archive?.at ?? 0)) || null,
    }
  }

  private sizeOf(book: Book | null): number {
    const size = this.seen.get(book?.id ?? "")?.looks.at(-1)
    return Number(size?.[0]?.[0] ?? 0)
  }

  private nameOf(id: string): string {
    const [said] = this.seen.get(id)?.looks[0]?.[0] ?? []
    return isRoom(said) ? said : this.names.of(id)
  }

  private blocksIn(id: string): Blocks {
    const [, lines = null, snapshot = null] = this.seen.get(id)?.looks ?? []
    return blocksIn(lines, snapshot)
  }

  private keptIn(archive: Book | null): Blocks {
    const { looks = [] } = this.seen.get(archive?.id ?? "") ?? {}
    return blocksIn(looks[0] ?? null, looks[1] ?? null)
  }

  /** The rooms that the index by person still mentions. */
  private async learn(people: Book[]) {
    await this.look("Person", people)
    for (const { id } of people)
      for (const [room] of this.seen.get(id)?.looks[0] ?? [])
        if (isRoom(room)) this.names.meet(room)
  }

  /** Reads again only what changed. */
  private async look(kind: Kind, books: Book[]) {
    const stale = books.filter(({ id, mark }) => {
      return this.seen.get(id)?.mark !== mark
    })
    for (let i = 0; i < stale.length; i += AT_ONCE) {
      const some = stale.slice(i, i + AT_ONCE)
      const jobs = some.map(({ file }) => ({
        ...{ file, statements: LOOKS[kind], most: MAX_ROWS },
      }))
      const answers = await this.reader.read(jobs, LOOK_MS)
      for (const [at, { id, mark }] of some.entries()) {
        const answer = answers[at]
        const looks = answer ? looksIn(answer) : null
        if (looks) this.seen.set(id, { mark, looks })
      }
    }
  }

  private prune(books: Book[]) {
    const alive = new Set(books.map(({ id }) => id))
    for (const id of this.seen.keys()) if (!alive.has(id)) this.seen.delete(id)
  }
}
