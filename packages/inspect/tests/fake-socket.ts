import type { Socket } from "../src/api/live.ts"
import type { LiveMessage } from "../src/api/protocol.ts"

/** A WebSocket that only does what the test tells it to. */
export class FakeSocket extends EventTarget implements Socket {
  isClosed = false

  close() {
    this.isClosed = true
    this.dispatchEvent(new Event("close"))
  }

  say(message: LiveMessage) {
    this.sayRaw(JSON.stringify(message))
  }

  sayRaw(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }))
  }
}

/** Opens one for each request, and keeps them all. */
export function sockets() {
  const all: FakeSocket[] = []
  const open = () => {
    const socket = new FakeSocket()
    all.push(socket)
    return socket
  }
  const last = () => {
    const socket = all.at(-1)
    if (!socket) throw new Error("nobody opened a WebSocket")
    return socket
  }
  return { all, open, last }
}
