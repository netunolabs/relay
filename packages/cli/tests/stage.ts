import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type RequestListener } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Message, messageOf, Relay } from "@netunolabs/relay-server"
import { memoryStore } from "@netunolabs/relay-server/memory"
import { toNode } from "@netunolabs/relay-server/node"
import { openChaos } from "../src/chaos/index.ts"
import type { RoomLimits } from "../src/config.ts"
import type { Chaos } from "../src/inspect/protocol.ts"
import { answerTicket } from "../src/local/dev-ticket.ts"
import { Engine } from "../src/local/engine.ts"
import { exampleAgent } from "../src/local/example-agent.ts"
import { forward } from "../src/local/forward.ts"
import { keysIn, publicKeysOf } from "../src/local/keys.ts"
import { Lines } from "../src/local/lines.ts"
import { Outbound } from "../src/local/outbound.ts"
import { runtimeOf } from "../src/local/runtime.ts"
import { EXAMPLE, type StartFlags, settingsOf } from "../src/local/settings.ts"
import { workerCode, wranglerFor } from "../src/worker.ts"
import { freePort } from "./running.ts"
import { Tab, until } from "./tab.ts"

/** A measure the Worker took, as it comes out in the log. */
export interface Measured {
  of: string
  room: string
  ms: number
  outcome: string
  block: string
  age: number
}

export interface RoomInfo {
  bootedAt: number
  connections: number
  bytes: number
  blocks: Record<string, { pending: number; attempts: number }>
}

export interface Stage {
  url: string
  chaos: Chaos
  engine: Engine
  lines: Lines
  outbound: Outbound
  relay: Relay
  measured: Measured[]
  /** What the Worker and `workerd` said. */
  said: string[]
  /** Two people in a new room. */
  pair(room: string): Promise<[ana: Tab, bia: Tab]>
  info(room: string): Promise<RoomInfo>
  stop(): Promise<void>
}

async function listen(port: number, answer: RequestListener) {
  const server = createServer(answer).listen(port, "127.0.0.1")
  await once(server, "listening")
  return server
}

/** The door and the `workerd` of `start`, inside this process, ready for faults. */
export async function openStage(
  flags: StartFlags = {},
  limits: Partial<RoomLimits> = {},
): Promise<Stage> {
  const state = mkdtempSync(join(tmpdir(), "relay-stage-"))
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const keys = await keysIn(state, url)
  const { config, api, agent } = settingsOf(
    { port: `${port}`, ...flags },
    { name: "stage", limits },
  )
  const { vars, ...wrangler } = wranglerFor(config)
  const secrets = {
    TICKET_PUBLIC_KEYS: publicKeysOf(keys),
    INTERNAL_SECRET: keys.secret,
    CALLBACK_SECRET: keys.callbackSecret,
  }
  const measured: Measured[] = []
  const said: string[] = []
  const outbound = new Outbound({
    api,
    agent: agent === "example" ? EXAMPLE : agent,
    ...(agent === "example" ? { example: exampleAgent(keys) } : {}),
  })
  const engine = await Engine.start({
    ...{ state: `${state}/state`, outbound, warned: () => {} },
    worker: runtimeOf(
      { ...wrangler, vars: { ...vars, DEBUG: "1" } },
      ...([secrets, await workerCode()] as const),
    ),
    heard({ message }) {
      if (message.startsWith('{"ev":"measure"'))
        measured.push(JSON.parse(message))
      else said.push(message)
    },
  })
  // `workerd` does not die with the process that started it.
  const close = async () => {
    try {
      await engine.stop()
    } finally {
      rmSync(state, { recursive: true, force: true, maxRetries: 5 })
    }
  }
  const relay = new Relay(keys)
  const lines = new Lines()
  const server = await listen(port, async (req, res) => {
    if (req.url === "/_dev/ticket") return answerTicket(relay, req, res)
    const { failure } = await forward(req, res, engine.url)
    if (failure && !res.headersSent) res.writeHead(502).end()
  }).catch(async (e) => {
    await close()
    throw e
  })
  server.on("upgrade", (req, socket, head) => {
    lines.connect(req, socket, head, engine.url)
  })
  const tabs: Tab[] = []
  const chaos = openChaos({ engine, lines, outbound, relay })
  return {
    ...{ url, engine, lines, outbound, relay, measured, said, chaos },
    async pair(room) {
      const [ana, bia] = ["ana", "bia"].map((name) => new Tab(url, name, room))
      if (!ana || !bia) throw new Error("ana or bia is missing")
      tabs.push(ana, bia)
      await Promise.all([ana.entered(), bia.entered()])
      await until(() => ana.others.includes("bia"), "ana sees bia")
      return [ana, bia]
    },
    info: (room) => relay.room(room).ask<RoomInfo>("info"),
    async stop() {
      for (const tab of tabs) tab.leave()
      for (const line of lines.all) line.cut()
      server.close()
      server.closeAllConnections()
      chaos.close()
      await close()
    },
  }
}

export interface App {
  /** The `--api` of `start`. */
  api: string
  seen: string[]
  /** What the conversations kept, in order. */
  kept(room: string): Message[]
  /** From now on, checks the signatures of this relay. */
  serve(relay: Relay): void
  /** Answers nobody until the function that it returns is called. */
  hold(): () => void
  stop(): void
}

/** The app that uses the relay, with its rooms in memory. */
export async function openApp(): Promise<App> {
  const store = memoryStore()
  const seen: string[] = []
  let handle: ReturnType<typeof toNode> | undefined
  let gate: Promise<void> | undefined
  const server = await listen(0, async (req, res) => {
    seen.push(req.url ?? "")
    await gate
    await handle?.(req, res)
  })
  const address = server.address()
  if (!address || typeof address === "string")
    throw new Error("the server has no port")
  return {
    ...{ api: `http://127.0.0.1:${address.port}/relay`, seen },
    kept: (room) =>
      [...store.block(room, "conversation:chat").rows.values()].flatMap(
        (row) => messageOf(row) ?? [],
      ),
    serve(relay) {
      handle = toNode(relay.handler(store))
    },
    hold() {
      const { promise, resolve } = Promise.withResolvers<void>()
      gate = promise
      return resolve
    },
    stop() {
      server.close()
      server.closeAllConnections()
    },
  }
}
