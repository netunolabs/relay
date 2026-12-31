import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Relay } from "@netunolabs/relay-server"
import { openChaos } from "../chaos/index.ts"
import { parseConfig, type RelayConfig } from "../config.ts"
import { Desk } from "../inspect/http/desk.ts"
import { LocalSource } from "../inspect/local.ts"
import { Logbook } from "../inspect/logbook.ts"
import { workerCode, wranglerFor } from "../worker.ts"
import { Child } from "./child.ts"
import { openDoor } from "./door.ts"
import { Engine } from "./engine.ts"
import { exampleAgent } from "./example-agent.ts"
import { openFolder, openTemporary } from "./folder.ts"
import { envOf, type Keys, keysIn, publicKeysOf } from "./keys.ts"
import { endLeftover, noteRuntime } from "./leftover.ts"
import { Lines } from "./lines.ts"
import { type Line, teller } from "./logs.ts"
import { Outbound } from "./outbound.ts"
import { Reach } from "./reach.ts"
import { runtimeOf } from "./runtime.ts"
import { welcome } from "./screen.ts"
import {
  EXAMPLE,
  type Settings,
  type StartFlags,
  settingsOf,
} from "./settings.ts"
import { Stop } from "./stop.ts"

const CONFIG_FILE = "netuno-relay.json"

const tell = (line: string) => console.error(`relay: ${line}`)

function configIn(root: string): RelayConfig | null {
  const file = join(root, CONFIG_FILE)
  return existsSync(file) ? parseConfig(readFileSync(file, "utf8")) : null
}

type Say = (line: string) => void

function outboundOf({ api, agent }: Settings, keys: Keys, say: Say): Outbound {
  const reach = new Reach()
  return new Outbound({
    api,
    agent: agent === "example" ? EXAMPLE : agent,
    ...(agent === "example" ? { example: exampleAgent(keys) } : {}),
    heard(outgoing, forwarded, ms) {
      const said = reach.news(outgoing, forwarded, ms)
      if (said) say(said)
    },
  })
}

interface Parts {
  settings: Settings
  keys: Keys
  state: string
  outbound: Outbound
  warned: Say
  heard(line: Line): void
}

async function startEngine(parts: Parts): Promise<Engine> {
  const { settings, keys, state, outbound, warned, heard } = parts
  const { vars, ...same } = wranglerFor(settings.config)
  const wrangler = { ...same, vars: { ...vars, DEBUG: "1" } }
  const secrets = {
    TICKET_PUBLIC_KEYS: publicKeysOf(keys),
    INTERNAL_SECRET: keys.secret,
    CALLBACK_SECRET: keys.callbackSecret,
  }
  return Engine.start({
    ...{ state, outbound, warned, heard },
    worker: runtimeOf(wrangler, secrets, await workerCode()),
  })
}

/** Runs the app until it exits, and passes on to it the signal that arrives here. */
async function runApp(command: string, keys: Keys, stop: Stop) {
  const child = new Child(command, envOf(keys))
  void stop.asked.then((signal) => child.signal(signal))
  const code = await child.exit
  if (!stop.isAsked)
    tell(
      `the --exec app exited with code ${code}, and the relay closes with it`,
    )
  return code
}

/** Starts the relay and only returns when it closes, with the exit code of the process. */
export async function runStart(flags: StartFlags): Promise<number> {
  const root = process.cwd()
  const settings = settingsOf(flags, configIn(root))
  const { url, port } = settings
  const stop = new Stop()
  let isClosing = false
  // While closing, everything goes down at once, and none of it is a problem. In a terminal,
  // Ctrl+C also kills `workerd`, before the app exits.
  const say: Say = (line) => void (isClosing || stop.isAsked || tell(line))
  // The same Ctrl+C can kill `workerd` before it gets here, and Miniflare says that it crashed.
  const warned: Say = (line) => void setTimeout(say, 100, line)
  const log: Say = flags.verbose
    ? (line) => process.stdout.write(`${line}\n`)
    : () => {}
  const undo: (() => unknown)[] = [() => stop.forget()]
  try {
    const folder = flags.ephemeral ? openTemporary() : openFolder(root)
    undo.push(() => folder.close())
    endLeftover(folder.path)
    if (flags.reset) folder.reset()
    undo.push(noteRuntime(folder.path))
    const keys = await keysIn(folder.path, url)
    const relay = new Relay(keys)
    const lines = new Lines()
    const door = await openDoor({ port, sdk: relay, lines, say })
    undo.push(() => door.close())
    const outbound = outboundOf(settings, keys, say)
    const logbook = new Logbook()
    const news = teller()
    const engine = await startEngine({
      ...{ settings, keys, state: folder.state, outbound, warned },
      heard(line) {
        logbook.hear(line)
        const said = news(line)
        if (said) say(said)
        log(`${line.level} ${line.message}`)
      },
    })
    undo.push(() => engine.stop())
    const chaos = openChaos({ engine, lines, outbound, relay })
    undo.push(() => chaos.close())
    const source = new LocalSource({
      ...{ settings, folder, lines, outbound, logbook, relay, chaos },
    })
    undo.push(() => source.close())
    const desk = new Desk(source)
    undo.push(() => desk.close())
    door.open({ relay: engine.url, desk })
    if (stop.isAsked) return 0
    process.stdout.write(welcome(settings, flags, folder))
    if (flags.exec) return await runApp(flags.exec, keys, stop)
    await stop.asked
    return 0
  } finally {
    isClosing = true
    for (const one of undo.reverse()) {
      try {
        await one()
      } catch (e) {
        console.error(e)
      }
    }
  }
}
