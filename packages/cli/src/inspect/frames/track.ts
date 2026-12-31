import type { FrameRow } from "../protocol.ts"
import { Inflater } from "./inflater.ts"
import type { Meaning } from "./meaning.ts"
import { BadWire, HeadReader, type Packet, WireReader } from "./wire.ts"

/** How much of a message is opened. The biggest edit that the room accepts fits easily. */
const MAX_OPEN = 4_000_000
/** `workerd` does not pass a message bigger than this. */
const MAX_COMPRESSED = 32_000_000

/** What is known without opening it: it cannot be read, or is not even a message. */
export type Said = Pick<Meaning, "type" | "about" | "flaw">

/** A decompressed message. */
export interface Message {
  op: Packet["op"]
  data: Buffer
  bytes: number
  wire: number
  said?: Said
}

const NONE = Buffer.alloc(0)

export const unread = (flaw: string): Said => ({
  ...{ type: "?", about: "could not be read", flaw },
})

/** What both sides agreed on in the handshake. */
export interface Deal {
  /** The status of the answer, once it comes. */
  status: number
  isCompressed: boolean
  /** Whether each compressed message depends on the ones before it, in each direction. */
  keeps: Record<FrameRow["way"], boolean>
}

export const noDeal = (): Deal => ({
  ...{ status: 0, isCompressed: false },
  keeps: { sent: true, received: true },
})

/** Reads from the answer what the server accepted. */
function settle(deal: Deal, head: string) {
  const [first = "", ...lines] = head.split("\r\n")
  deal.status = Number(first.split(" ")[1]) || 0
  const extensions = lines
    .filter((line) => /^sec-websocket-extensions:/i.test(line))
    .join()
  deal.isCompressed = extensions.includes("permessage-deflate")
  deal.keeps = {
    sent: !extensions.includes("client_no_context_takeover"),
    received: !extensions.includes("server_no_context_takeover"),
  }
}

const saidBy = (e: unknown) => (e instanceof Error ? e.message : `${e}`)

/** One direction of a connection: from raw bytes to messages. */
export class Track {
  readonly way: FrameRow["way"]
  private readonly deal: Deal
  private readonly head = new HeadReader()
  private readonly wire = new WireReader({
    ...{ plain: MAX_OPEN, compressed: MAX_COMPRESSED },
  })
  private inflater: Inflater | null = null
  private isOpen = false
  /** It lost its place: nothing after this can be read. */
  isLost = false

  constructor(way: FrameRow["way"], deal: Deal) {
    this.way = way
    this.deal = deal
  }

  async *read(bytes: Buffer): AsyncGenerator<Message> {
    if (this.isLost) return
    try {
      const left = this.isOpen ? bytes : this.enter(bytes)
      if (this.isLost) yield this.refusal(bytes)
      if (this.isLost || !left?.length) return
      for (const packet of this.wire.read(left))
        yield packet.isCompressed ? await this.inflate(packet) : packet
    } catch (e) {
      if (!(e instanceof BadWire)) throw e
      yield this.lose(e.message)
    }
  }

  /** Gives up on this direction, and says why. */
  lose(flaw: string): Message {
    this.isLost = true
    this.close()
    return { op: "binary", data: NONE, bytes: 0, wire: 0, said: unread(flaw) }
  }

  close() {
    this.inflater?.close()
  }

  private enter(bytes: Buffer): Buffer | null {
    const got = this.head.read(bytes)
    if (!got) return null
    this.isOpen = true
    if (this.way === "sent") return got.left
    settle(this.deal, got.head)
    // A refusal is a plain HTTP answer, with no frames.
    this.isLost = this.deal.status !== 101
    return got.left
  }

  private refusal(bytes: Buffer): Message {
    const about = `the connection was refused, with status ${this.deal.status}`
    const size = bytes.length
    const said = { type: "http", about }
    return { op: "text", data: bytes, bytes: size, wire: size, said }
  }

  private async inflate(packet: Packet): Promise<Message> {
    const { deal, way } = this
    const { data, bytes, wire, op } = packet
    try {
      if (!deal.isCompressed)
        throw new Error("it came compressed without an agreement")
      if (data.length < bytes) throw new Error("too big to open")
      this.inflater ??= new Inflater(MAX_OPEN, deal.keeps[way])
      return { op, wire, ...(await this.inflater.open(data)) }
    } catch (e) {
      this.inflater?.close()
      return { op, data, bytes, wire, said: unread(saidBy(e)) }
    }
  }
}
