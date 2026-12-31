import { once } from "node:events"
import { createServer } from "node:net"
import { portsOf } from "./stack.ts"

const STEP = 5
const TRIES = 40

async function isFree(port: number): Promise<boolean> {
  const server = createServer().listen(port, "127.0.0.1")
  try {
    await once(server, "listening")
    return true
  } catch {
    return false
  } finally {
    server.close()
  }
}

/** The first port, from this one on, with room for a stack: another test may be running. */
export async function freeFrom(base: number): Promise<number> {
  for (let port = base; port < base + STEP * TRIES; port += STEP) {
    const free = await Promise.all(portsOf(port).map(isFree))
    if (free.every(Boolean)) return port
  }
  throw new Error(`no free port from ${base} on`)
}
