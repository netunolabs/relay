import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { connect, type Socket } from "node:net"
import { constants, deflateRawSync } from "node:zlib"
import { onTestFinished } from "vitest"
import { Recorder } from "../../src/inspect/frames/recorder.ts"
import { Lines } from "../../src/local/lines.ts"
import { until } from "../tab.ts"
import { serve } from "../web.ts"

export const OP = { more: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 }

interface FrameOptions {
  isLast?: boolean
  isCompressed?: boolean
  /** The browser masks everything it sends. */
  isMasked?: boolean
}

/** A WebSocket frame, byte by byte. */
export function frame(
  op: number,
  content: Buffer | string,
  { isLast = true, isCompressed = false, isMasked = false }: FrameOptions = {},
): Buffer {
  const data = Buffer.from(content as Buffer)
  const { length } = data
  const extra = length < 126 ? 0 : length < 65_536 ? 2 : 8
  const head = Buffer.alloc(2 + extra)
  head[0] = (isLast ? 0x80 : 0) | (isCompressed ? 0x40 : 0) | op
  head[1] =
    (isMasked ? 0x80 : 0) | (extra === 0 ? length : extra === 2 ? 126 : 127)
  if (extra === 2) head.writeUInt16BE(length, 2)
  if (extra === 8) head.writeBigUInt64BE(BigInt(length), 2)
  if (!isMasked) return Buffer.concat([head, data])
  const mask = randomBytes(4)
  const hidden = data.map((byte, i) => byte ^ (mask[i % 4] ?? 0))
  return Buffer.concat([head, mask, hidden])
}

/** A message compressed on its own, without the four bytes that the protocol removes. */
export const squeezed = (content: Buffer | string): Buffer =>
  deflateRawSync(content, { finishFlush: constants.Z_SYNC_FLUSH }).subarray(
    0,
    -4,
  )

export const CLAIMS = { sub: "user:ana", name: "Ana", room: "room" }
export const SIGNATURE = "the-signature-nobody-sees"
const part = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")
export const TICKET = `${part({ kid: "local" })}.${part(CLAIMS)}.${SIGNATURE}`

const switched = (extensions: string) =>
  `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n${extensions}\r\n`

export interface Passing {
  recorder: Recorder
  lines: Lines
  tab: Socket
  room: Socket
  /** What reached each end. The part of the tab leaves out the handshake. */
  heard: { tab: Buffer; room: Buffer }
}

/** Everything that reaches one end. Joined only on a read: joining at each piece is quadratic. */
function ear(socket: Socket): () => Buffer {
  let parts: Buffer[] = []
  socket.on("data", (bytes: Buffer) => parts.push(bytes))
  return () => {
    parts = [Buffer.concat(parts)]
    return parts[0] as Buffer
  }
}

/** A tab, the door with the recorder, and the room, over real TCP. */
export async function passing({
  extensions = "",
  answer = switched(extensions && `${extensions}\r\n`),
  path = "/rooms/room",
} = {}): Promise<Passing> {
  const lines = new Lines()
  const recorder = new Recorder(lines)
  const [relay, door] = [await serve(() => {}), await serve(() => {})]
  door.server.on("upgrade", (req, socket, head) => {
    lines.connect(req, socket, head, relay.url)
  })
  const upgraded = once(relay.server, "upgrade") as Promise<[unknown, Socket]>
  const tab = connect(Number(door.url.port), "127.0.0.1")
  tab.on("error", () => {})
  tab.write(
    `GET ${path} HTTP/1.1\r\nhost: relay\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-protocol: realtime.v1, ${TICKET}\r\n\r\n`,
  )
  const [, room] = await upgraded
  room.on("error", () => {})
  // On a Node server, the end of the other side only closes half.
  room.once("end", () => room.end())
  onTestFinished(() => {
    recorder.close()
    for (const socket of [tab, room]) socket.destroy()
  })
  const [atTab, atRoom] = [ear(tab), ear(room)]
  const heard = {
    get tab() {
      return atTab().subarray(answer.length)
    },
    get room() {
      return atRoom()
    },
  }
  room.write(answer)
  await until(() => atTab().length >= answer.length, "the handshake")
  return { recorder, lines, tab, room, heard }
}

/** Waits until the recording has this many frames. */
export async function recorded({ recorder }: Passing, count: number) {
  await until(() => recorder.last >= count, `${count} frames in the recording`)
  await recorder.settled()
  return recorder.rows({ max: 5_000 }).rows
}
