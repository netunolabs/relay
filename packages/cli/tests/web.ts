import { createHash } from "node:crypto"
import { once } from "node:events"
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type RequestOptions,
  request,
  type Server,
} from "node:http"
import { connect } from "node:net"
import { networkInterfaces } from "node:os"
import { text } from "node:stream/consumers"
import { SUBPROTOCOL } from "@netunolabs/relay-contract"
import { onTestFinished } from "vitest"

export async function serve(
  answer: RequestListener,
): Promise<{ url: URL; server: Server }> {
  const server = createServer(answer).listen(0, "127.0.0.1")
  await once(server, "listening")
  onTestFinished(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  if (!address || typeof address === "string")
    throw new Error("the server has no port")
  return { url: new URL(`http://127.0.0.1:${address.port}`), server }
}

/** Opens every WebSocket that reaches this server, sends this and never closes it. */
export function openAll(server: Server, first?: object) {
  server.on("upgrade", ({ headers }, socket) => {
    const key = `${headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`
    const accept = createHash("sha1").update(key).digest("base64")
    const lines = [
      "HTTP/1.1 101 Switching Protocols",
      ...["Upgrade: websocket", "Connection: Upgrade"],
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${SUBPROTOCOL}`,
    ]
    socket.on("error", () => {}).write(`${lines.join("\r\n")}\r\n\r\n`)
    if (!first) return
    const text = Buffer.from(JSON.stringify(first))
    socket.write(Buffer.from([0x81, text.length, ...text]))
  })
}

/** The address of this computer for other machines, if it has one. */
export const LAN = Object.values(networkInterfaces())
  .flat()
  .find((at) => at?.family === "IPv4" && !at.internal)?.address

/** Knocks on a port as another machine would. */
export async function knock(port: number): Promise<void> {
  const socket = connect(port, LAN)
  try {
    await once(socket, "connect")
  } finally {
    socket.destroy()
  }
}

export interface Said {
  status: number | undefined
  headers: IncomingMessage["headers"]
  body: string
}

/** A request with any header, even `Host`, which `fetch` does not let you set. */
export async function ask(
  url: string | URL,
  { body, ...options }: RequestOptions & { body?: string } = {},
): Promise<Said> {
  const asked = request(url, options)
  asked.end(body)
  const [res] = (await once(asked, "response")) as [IncomingMessage]
  return {
    ...{ status: res.statusCode, headers: res.headers },
    body: await text(res),
  }
}
