import { execFile } from "node:child_process"
import { once } from "node:events"
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import type { Duplex } from "node:stream"
import { promisify } from "node:util"
import type { Relay } from "@netunolabs/relay-server"
import type { Desk } from "../inspect/http/desk.ts"
import { Problem } from "../problem.ts"
import { answerTicket } from "./dev-ticket.ts"
import { forward, tunnel } from "./forward.ts"
import type { Lines } from "./lines.ts"
import { endSocket, isHere, isTurnedAway } from "./loopback.ts"
import { DEFAULT_PORT } from "./settings.ts"

export const HOST = "127.0.0.1"
/** What belongs to the CLI, and not to the relay: none of it exists in the cloud. */
const OURS = /^\/(?:_dev|_inspect)(?:\/|$)/

export interface DoorOptions {
  port: number
  sdk: Relay
  /** Where each WebSocket that goes through is recorded. */
  lines: Lines
  say(line: string): void
}

/** What is on the other side. */
export interface Behind {
  relay: URL
  /** Who answers `/_inspect`. */
  desk: Desk
}

export interface Door {
  /** Connects the door to the relay. Whoever arrived before was waiting. */
  open(behind: Behind): void
  close(): Promise<void>
}

/** Who listens on this port, if the system tells. */
async function ownerOf(port: number): Promise<string> {
  const args = ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"]
  const said = await promisify(execFile)("lsof", args).catch(() => null)
  const [, pid, name] = /^p(\d+)[\s\S]*?^c(.+)$/m.exec(said?.stdout ?? "") ?? []
  return pid ? `, by ${name} (process ${pid})` : ""
}

async function isFree(port: number): Promise<boolean> {
  const probe = createServer().listen(port, HOST)
  try {
    await once(probe, "listening")
    return true
  } catch {
    return false
  } finally {
    probe.close()
  }
}

async function taken(port: number): Promise<Problem> {
  let next = port + 1
  while (next < port + 20 && !(await isFree(next))) next++
  return new Problem(
    `port ${port} is already in use${await ownerOf(port)}. Use another one: --port ${next}`,
  )
}

export async function whyNot(e: unknown, port: number): Promise<unknown> {
  const { code } = e as NodeJS.ErrnoException
  if (code === "EADDRINUSE") return taken(port)
  if (code !== "EACCES") return e
  return new Problem(
    `the system does not allow port ${port}: it reserves the ones below 1024. Use another one, like --port ${DEFAULT_PORT}`,
  )
}

/** Says once, for each page, why it cannot enter. The browser does not tell. */
function doorman(say: (line: string) => void) {
  const told = new Set<string>()
  return ({ headers: { origin } }: IncomingMessage) => {
    if (!origin || isHere(origin) || told.has(origin)) return
    told.add(origin)
    say(
      `the page ${origin} cannot enter: \`relay start\` only serves the pages of this computer. Open it at http://localhost`,
    )
  }
}

export const urlOf = ({ url = "/" }: IncomingMessage) =>
  URL.parse(url, `http://${HOST}`)

const isOurs = (url: URL | null): url is URL =>
  url !== null && OURS.test(url.pathname)

/** Opens the only URL that the app knows, and only for this computer. */
export async function openDoor(options: DoorOptions): Promise<Door> {
  const { port, sdk, lines, say } = options
  const { promise: behind, resolve: open } = Promise.withResolvers<Behind>()
  const sockets = new Set<Duplex>()
  const greet = doorman(say)

  const onRequest = async (req: IncomingMessage, res: ServerResponse) => {
    greet(req)
    const url = urlOf(req)
    if (!url) return void res.writeHead(400).end()
    if (isOurs(url)) {
      if (isTurnedAway(req, res)) return
      if (url.pathname === "/_dev/ticket") return answerTicket(sdk, req, res)
      if (url.pathname.startsWith("/_dev")) return void res.writeHead(404).end()
      const { desk } = await behind
      return desk.request(req, res, url)
    }
    const { failure } = await forward(req, res, (await behind).relay)
    if (failure && !res.headersSent) res.writeHead(502).end()
  }

  const onUpgrade = async (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => {
    greet(req)
    // Without this, a tab that goes away before the relay starts would crash the process.
    socket.on("error", () => socket.destroy())
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
    const url = urlOf(req)
    if (!isOurs(url)) {
      const { relay } = await behind
      return tunnel(req, socket, head, relay, lines)
    }
    if (isTurnedAway(req, socket)) return
    if (url.pathname.startsWith("/_dev"))
      return endSocket(socket, "404 Not Found")
    const { desk } = await behind
    desk.upgrade(req, socket, url)
  }
  const server = createServer((req, res) => {
    onRequest(req, res).catch((e) => {
      console.error(e)
      res.destroy()
    })
  })
  server.on("upgrade", (req, socket, head) => {
    onUpgrade(req, socket, head).catch((e) => {
      console.error(e)
      socket.destroy()
    })
  })

  server.listen(port, HOST)
  try {
    await once(server, "listening")
  } catch (e) {
    throw await whyNot(e, port)
  }
  return {
    open,
    async close() {
      const closed = once(server, "close")
      server.close()
      server.closeAllConnections()
      for (const socket of sockets) socket.destroy()
      await closed
    },
  }
}
