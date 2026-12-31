import type { Relay } from "@netunolabs/relay-server"
import type * as Yjs from "yjs"

/** What a piece of a server finds around it, besides the public names of the server. */
declare global {
  const relay: Relay
  const room: ReturnType<Relay["room"]>
  const request: Request
  const Y: typeof Yjs
}
