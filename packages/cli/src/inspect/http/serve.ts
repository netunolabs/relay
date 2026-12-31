import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"
import { HOST, urlOf, whyNot } from "../../local/door.ts"
import { endSocket, isTurnedAway } from "../../local/loopback.ts"
import { PAGE, type Source } from "../protocol.ts"
import { Desk } from "./desk.ts"

export interface Served {
  /** Where the screen opens. */
  url: string
  close(): Promise<void>
}

/** Opens the screen on a port of its own, for a source that is not `start`. */
export async function serveSource(
  source: Source,
  port: number,
): Promise<Served> {
  const desk = new Desk(source)
  const sockets = new Set<Duplex>()
  const server = createServer(async (req, res) => {
    if (isTurnedAway(req, res)) return
    const url = urlOf(req)
    if (url?.pathname.startsWith(PAGE)) return desk.request(req, res, url)
    res.writeHead(302, { location: PAGE }).end()
  })
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => socket.destroy())
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
    if (isTurnedAway(req, socket)) return
    const url = urlOf(req)
    if (url) desk.upgrade(req, socket, url)
    else endSocket(socket, "400 Bad Request")
  })
  server.listen(port, HOST)
  try {
    await once(server, "listening")
  } catch (e) {
    throw await whyNot(e, port)
  }
  const at = server.address() as AddressInfo
  return {
    url: `http://${HOST}:${at.port}${PAGE}`,
    async close() {
      const closed = once(server, "close")
      desk.close()
      server.close()
      server.closeAllConnections()
      for (const socket of sockets) socket.destroy()
      await closed
    },
  }
}
