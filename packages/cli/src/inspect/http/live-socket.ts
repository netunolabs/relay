import { createHash } from "node:crypto"
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import { endSocket } from "../../local/loopback.ts"
import { WireReader } from "../frames/wire.ts"
import type { LiveMessage } from "../protocol.ts"

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
/** What can wait for a screen that does not read. Over this, it misses what comes next. */
const MAX_WAITING = 4_000_000
const GOING_AWAY = 1001
const OP = { text: 0x1, close: 0x8, pong: 0xa }

/** A whole frame, unmasked, as a server sends it. */
function frameOf(op: number, data: Buffer): Buffer {
  const { length } = data
  const size = length < 126 ? 0 : length < 65_536 ? 2 : 8
  const head = Buffer.alloc(2 + size)
  head[0] = 0x80 | op
  head[1] = size === 0 ? length : size === 2 ? 126 : 127
  if (size === 2) head.writeUInt16BE(length, 2)
  if (size === 8) head.writeBigUInt64BE(BigInt(length), 2)
  return Buffer.concat([head, data])
}

/** The WebSocket of a screen: it listens, and only JSON goes out from here. */
export class LiveSocket {
  private readonly socket: Duplex
  private hasMissed = false

  private constructor(socket: Duplex) {
    this.socket = socket
  }

  /** Accepts the handshake, or refuses it and returns null. */
  static accept(req: IncomingMessage, socket: Duplex): LiveSocket | null {
    const { upgrade = "", "sec-websocket-key": key } = req.headers
    if (upgrade.toLowerCase() !== "websocket" || !key) {
      endSocket(socket, "400 Bad Request")
      return null
    }
    const accept = createHash("sha1").update(`${key}${GUID}`).digest("base64")
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`,
    )
    const live = new LiveSocket(socket)
    live.listen()
    return live
  }

  tell(message: LiveMessage) {
    const { socket } = this
    if (!socket.writable) return
    if (socket.writableLength > MAX_WAITING) this.hasMissed = true
    else socket.write(frameOf(OP.text, Buffer.from(JSON.stringify(message))))
  }

  /** Tells when a screen that missed something reads again. */
  returned(then: () => void) {
    this.socket.on("drain", () => {
      if (!this.hasMissed) return
      this.hasMissed = false
      then()
    })
  }

  closed(then: () => void) {
    this.socket.once("close", then)
  }

  close(code = GOING_AWAY) {
    const data = Buffer.alloc(2)
    data.writeUInt16BE(code)
    const { socket } = this
    if (!socket.writable) return void socket.destroy()
    socket.end(frameOf(OP.close, data), () => socket.destroy())
  }

  private listen() {
    const { socket } = this
    const reader = new WireReader({ plain: 125, compressed: 0 })
    socket.on("data", (bytes: Buffer) => {
      try {
        for (const { op, data } of reader.read(bytes)) {
          if (op === "close") return this.close(1000)
          if (op === "ping") socket.write(frameOf(OP.pong, data))
        }
      } catch {
        socket.destroy()
      }
    })
  }
}
