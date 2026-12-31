import { setImmediate as breathe } from "node:timers/promises"
import { isObject } from "@netunolabs/relay-contract"
import type { Line, Lines } from "../../local/lines.ts"
import {
  type FrameDetail,
  type FrameRow,
  type FramesAsk,
  type LineRow,
  MAX_BODY_BYTES,
  MAX_FRAMES,
  type Rows,
  type Tally,
  type TicketView,
} from "../protocol.ts"
import { bodyOf, Kept, Tape } from "../tape.ts"
import { ticketIn } from "../ticket-view.ts"
import { meaningOf } from "./meaning.ts"
import { type Message, noDeal, type Said, Track } from "./track.ts"
import type { Packet } from "./wire.ts"

const MAX_BYTES = 32_000_000
/** What can wait to be read. Over this, the direction that brings the most stops being recorded. */
const MAX_WAITING = 64_000_000
/** How long the recording holds the process before it lets the door's traffic go on. */
const SLICE_MS = 2
/** Not a frame: it stands for the missing one when a connection ends with no `ws:close`. */
const LOST: Said = {
  type: "ws:lost",
  about: "the connection dropped without a close",
}

/** A connection, without its sockets: the frames refer to it even after it closes. */
interface Known {
  from: Pick<FrameRow, "line" | "room" | "person" | "name">
  ticket: TicketView | null
  connection: string | null
  tally: Record<FrameRow["way"], Tally>
  /** One of the sides sent a close. */
  hasClosed: boolean
}

interface Taken extends Pick<FrameRow, "n" | "at" | "way" | "bytes" | "wire"> {
  op: Packet["op"]
  known: Known
  body: Kept
  said: Said | null
}

interface Waiting {
  known: Known
  track: Track
  bytes: Buffer
  at: number
}

const textIn = (v: unknown): string | null => (typeof v === "string" ? v : null)

/** Who the room says this connection is, in the first frame. */
function connectionIn(data: Buffer): string | null {
  try {
    const frame: unknown = JSON.parse(data.toString())
    return isObject(frame) && frame.t === "init" ? textIn(frame.me) : null
  } catch {
    return null
  }
}

function saidOf(taken: Taken): Said {
  if (taken.said) return taken.said
  const { op, body, way } = taken
  const { type, about, flaw } = body.isGone
    ? { type: "?", about: "no longer in memory" }
    : meaningOf(op, body.data, body.isWhole, way)
  taken.said = { type, about, ...(flaw ? { flaw } : {}) }
  return taken.said
}

function rowOf(taken: Taken): FrameRow {
  const { n, at, way, bytes, wire, known } = taken
  const { type, about } = saidOf(taken)
  return { n, at, ...known.from, way, type, about, bytes, wire }
}

/** Copies what goes through the door's connections. It only keeps the bytes, and reads them later. */
export class Recorder {
  private readonly tape = new Tape<Taken>(MAX_FRAMES, MAX_BYTES, ({ body }) => [
    body,
  ])
  private readonly open = new Map<Line, Known>()
  private readonly undo: () => void
  private readonly entered: (room: string) => void
  private queue: Waiting[] = []
  private waiting = 0
  /** How much each direction of a connection has waiting. */
  private readonly behind = new Map<Track, { known: Known; bytes: number }>()
  private work: Promise<void> | null = null
  private isClosed = false

  /** `entered` hears the room of each connection that a room let in. */
  constructor(lines: Lines, entered: (room: string) => void = () => {}) {
    this.entered = entered
    this.undo = lines.opened((line) => this.follow(line))
  }

  /** The number of the last frame. */
  get last(): number {
    return this.tape.last
  }

  /** Waits until everything that went through is read. */
  async settled(): Promise<void> {
    while (this.work) await this.work
  }

  /** The ones after this, up to a limit: it costs to say what each one is. */
  since(n: number, most: number): FrameRow[] {
    return this.tape.since(n).slice(-most).map(rowOf)
  }

  rows(ask: FramesAsk): Rows<FrameRow> {
    const { type, person, line, room } = ask
    const { rows, hasMore } = this.tape.rows(ask, (taken) => {
      const { from } = taken.known
      return (
        (line === undefined || from.line === line) &&
        (room === undefined || from.room === room) &&
        (person === undefined || from.person === person) &&
        (type === undefined || saidOf(taken).type === type)
      )
    })
    return { rows: rows.map(rowOf), hasMore }
  }

  find(n: number): FrameDetail | null {
    const taken = this.tape.find(n)
    if (!taken) return null
    const { op, body, way } = taken
    const row = rowOf(taken)
    const isBinary = op === "binary" || row.type === "?"
    const { flaw } = saidOf(taken)
    const { doc, close } =
      body.isWhole && !flaw ? meaningOf(op, body.data, true, way) : {}
    return {
      ...{ ...row, body: bodyOf(body, isBinary) },
      ...(doc ? { doc } : {}),
      ...(close ? { close } : {}),
      ...(flaw ? { flaw } : {}),
    }
  }

  /** The open connections. */
  lines(): LineRow[] {
    return [...this.open].map(([line, { from, ticket, connection, tally }]) => {
      const { id, path, at, isFrozen, delay } = line
      const { room, person, name } = from
      return {
        ...{ id, path, room, person, name, connection, ticket },
        ...{ at, isFrozen, delay },
        ...{ sent: { ...tally.sent }, received: { ...tally.received } },
      }
    })
  }

  close() {
    this.isClosed = true
    this.undo()
  }

  private follow(line: Line) {
    const deal = noDeal()
    const none = () => ({ frames: 0, bytes: 0 })
    const { id, room, person, claims, headers } = line
    const known: Known = {
      from: { line: id, room, person, name: textIn(claims.name) },
      ...{ connection: null, ticket: ticketIn(headers) },
      ...{ tally: { sent: none(), received: none() }, hasClosed: false },
    }
    this.open.set(line, known)
    const [sent, received] = [
      new Track("sent", deal),
      new Track("received", deal),
    ]
    line.watch({
      sent: (bytes) => this.put(known, sent, bytes),
      received: (bytes) => this.put(known, received, bytes),
      closed: () => {
        const at = Date.now()
        this.open.delete(line)
        void this.settled().then(() => {
          sent.close()
          received.close()
          // A direction that stopped being read may have carried the close.
          const isRead = !sent.isLost && !received.isLost
          if (deal.status === 101 && isRead && !known.hasClosed)
            this.lose(known, at)
        })
      },
    })
  }

  private lose(known: Known, at: number) {
    if (this.isClosed) return
    this.tape.add((n) => ({
      ...{ n, at, way: "received", op: "close", bytes: 0, wire: 0 },
      ...{ known, said: LOST, body: new Kept() },
    }))
  }

  // Runs in the path of the traffic: nothing here can take long or throw.
  private put(known: Known, track: Track, bytes: Buffer) {
    if (this.isClosed || track.isLost) return
    const at = Date.now()
    if (this.waiting > MAX_WAITING) this.loseHeaviest(at)
    if (track.isLost) return
    this.queue.push({ known, track, bytes, at })
    this.count(track, known, bytes.length)
    this.work ??= this.run().finally(() => {
      this.work = null
    })
  }

  private count(track: Track, known: Known, bytes: number) {
    const left = (this.behind.get(track)?.bytes ?? 0) + bytes
    if (left) this.behind.set(track, { known, bytes: left })
    else this.behind.delete(track)
    this.waiting += bytes
  }

  private loseHeaviest(at: number) {
    const [heaviest] = [...this.behind].sort(
      ([, a], [, b]) => b.bytes - a.bytes,
    )
    if (!heaviest) return
    const [track, { known, bytes }] = heaviest
    this.count(track, known, -bytes)
    const why = "too much went through at once, and the recording stopped"
    this.take(known, track, track.lose(why), at)
  }

  private async run() {
    await breathe()
    let began = performance.now()
    while (this.queue.length) {
      const batch = this.queue
      this.queue = []
      for (const { known, track, bytes, at } of batch) {
        for await (const message of track.read(bytes))
          this.take(known, track, message, at)
        // One that lost its recording midway already left the count.
        if (this.behind.has(track)) this.count(track, known, -bytes.length)
        if (performance.now() - began < SLICE_MS) continue
        await breathe()
        began = performance.now()
      }
    }
  }

  private greet(known: Known, data: Buffer) {
    known.connection = connectionIn(data)
    const { room } = known.from
    if (known.connection && room) this.entered(room)
  }

  private take(known: Known, { way }: Track, message: Message, at: number) {
    const { op, data, bytes, wire } = message
    const tally = known.tally[way]
    tally.frames++
    tally.bytes += wire
    known.hasClosed ||= op === "close"
    if (way === "received" && op === "text" && tally.frames === 1)
      this.greet(known, data)
    const isWhole = data.length === bytes
    // A body over the limit can only be read now, while it is whole.
    const isBig = bytes > MAX_BODY_BYTES
    const said =
      message.said ?? (isBig ? meaningOf(op, data, isWhole, way) : null)
    this.tape.add((n) => ({
      ...{ n, at, way, op, bytes, wire, known, said },
      body: Kept.of(data, bytes),
    }))
  }
}
