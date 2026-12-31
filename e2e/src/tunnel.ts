import type { IncomingMessage } from "node:http"
import { connect } from "node:net"
import type { Duplex } from "node:stream"

/** Passes the connection of a room to the relay on this port. */
export const tunnel =
  (port: number) => (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const up = connect(port, "127.0.0.1", () => {
      const headers = req.rawHeaders.reduce(
        (all, v, i) => all + (i % 2 ? `${v}\r\n` : `${v}: `),
        "",
      )
      up.write(`GET ${req.url} HTTP/1.1\r\n${headers}\r\n`)
      up.write(head)
      socket.pipe(up).pipe(socket)
    })
    for (const end of ["error", "close"]) {
      up.on(end, () => socket.destroy())
      socket.on(end, () => up.destroy())
    }
  }
