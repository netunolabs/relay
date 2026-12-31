import { readdirSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import {
  Log,
  LogLevel,
  Miniflare,
  type MiniflareWorkerConfig,
  type WorkerdStructuredLog,
} from "miniflare"
import type { Outbound } from "./outbound.ts"
import { WORKER_NAME } from "./settings.ts"

export interface EngineOptions {
  worker: MiniflareWorkerConfig
  /** Where the rooms are kept. */
  state: string
  outbound: Outbound
  /** Each line that the Worker and `workerd` write. */
  heard(line: WorkerdStructuredLog): void
  /** What Miniflare itself has to say. */
  warned(message: string): void
}

/** The classes of the Worker that keep something. */
export type Kind = "Room" | "Archive" | "Person"

/**
 * `done`: it left memory. `asleep`: it was not in memory. `busy`: it is in the middle of
 * something, and leaves when that ends.
 */
export type Slept = "done" | "asleep" | "busy"

const KINDS: Kind[] = ["Room", "Archive", "Person"]
const BINDINGS = { Room: "ROOM", Archive: "ARCHIVE", Person: "PEOPLE" } as const
const BUSY_MS = 3_000
const AT_ONCE = 50
/** The object was not in memory, or `workerd` crashed midway, with everything in its memory. */
const GONE = /not currently running|^fetch failed$/
/** `workerd` complains about an alarm changed from outside, and only `relay chaos` changes one. */
const OUR_ALARM = "NOSENTRY SQLite alarm"
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

type Options = ConstructorParameters<typeof Miniflare>[0]

class Notes extends Log {
  private readonly tell: (message: string) => void

  constructor(tell: (message: string) => void) {
    super(LogLevel.WARN)
    this.tell = tell
  }

  protected override log(message: string) {
    this.tell(message)
  }
}

/**
 * Creates it without letting Miniflare hear the signals: on the first one, it would exit the
 * process before the `--exec` app and the door close.
 */
function created(options: Options) {
  const before = SIGNALS.map((name) => new Set(process.listeners(name)))
  const miniflare = new Miniflare(options)
  for (const [i, name] of SIGNALS.entries())
    for (const listener of process.listeners(name))
      if (!before[i]?.has(listener)) process.off(name, listener)
  return miniflare
}

/** The relay, running on the same `workerd` as the cloud. */
export class Engine {
  /** Where it listens: any free port, only on this computer. */
  readonly url: URL
  private readonly miniflare: Miniflare
  private readonly options: Options
  private readonly state: string

  private constructor(
    miniflare: Miniflare,
    options: Options,
    url: URL,
    state: string,
  ) {
    this.miniflare = miniflare
    this.options = options
    this.url = url
    this.state = state
  }

  static async start(options: EngineOptions): Promise<Engine> {
    const { worker, state, outbound, heard, warned } = options
    const all: Options = {
      ...{ host: "127.0.0.1", port: 0, cf: false },
      // Without these two, it announces itself to other processes and sends data to Cloudflare.
      ...{ enableDevRegistry: false, telemetry: { enabled: false } },
      resourcePersistencePath: state,
      log: new Notes(warned),
      handleStructuredLogs(line) {
        if (!line.message.startsWith(OUR_ALARM)) heard(line)
      },
      workers: [
        {
          config: worker,
          dev: {
            outboundService: { type: "node-handler", handler: outbound.handle },
          },
        },
      ],
    }
    const miniflare = created(all)
    try {
      const engine = new Engine(miniflare, all, await miniflare.ready, state)
      engine.warm()
      return engine
    } catch (e) {
      await miniflare.dispose().catch(() => {})
      throw e
    }
  }

  /** The id of the object with this name. Does not wake it. */
  async idOf(kind: Kind, name: string): Promise<string> {
    const { miniflare } = this
    const all = await miniflare.getDurableObjectNamespace(BINDINGS[kind])
    return all.idFromName(name).toString()
  }

  /** The SQLite file where an object keeps everything. Without the id, the class's alarm scheduler. */
  fileOf(kind: Kind, id = "metadata"): string {
    return join(this.folderOf(kind), `${id}.sqlite`)
  }

  /** The ids of the objects that have a file. */
  idsOf(kind: Kind): string[] {
    try {
      const files = readdirSync(this.folderOf(kind))
      return files.flatMap(
        (file) => /^([0-9a-f]{64})\.sqlite$/.exec(file)?.[1] ?? [],
      )
    } catch {
      return []
    }
  }

  /** Unloads an object from memory, with its connections open. It only happens when it is idle. */
  async hibernate(kind: Kind, id: string): Promise<Slept> {
    const { miniflare } = this
    const how = { id, webSockets: "hibernate" } as const
    const slept = miniflare
      .unsafeEvictDurableObject(WORKER_NAME, kind, how)
      .then(
        () => "done" as const,
        (e: Error) => {
          if (GONE.test(e.message)) return "asleep" as const
          throw e
        },
      )
    const late = sleep(BUSY_MS, "busy" as const, { ref: false })
    return Promise.race([slept, late])
  }

  /** The first time that something leaves memory is much slower, and an alarm does not wait. */
  private warm() {
    void this.idOf("Room", "")
      .then((id) => this.hibernate("Room", id))
      .catch(() => {})
  }

  /** The same, for everything in memory. Returns how many rooms went to sleep and how many did not. */
  async hibernateAll(): Promise<Record<Slept, number>> {
    const count = { done: 0, asleep: 0, busy: 0 }
    for (const kind of KINDS) {
      const ids = this.idsOf(kind)
      for (let i = 0; i < ids.length; i += AT_ONCE) {
        const some = ids.slice(i, i + AT_ONCE)
        const all = some.map((id) => this.hibernate(kind, id))
        for (const slept of await Promise.all(all))
          if (kind === "Room") count[slept]++
      }
    }
    return count
  }

  /** `workerd` again, at the same URL. Every connection drops. */
  async restart(): Promise<void> {
    await this.miniflare.setOptions(this.options)
    await this.miniflare.ready
    this.warm()
  }

  private folderOf(kind: Kind): string {
    return join(this.state, "do", `${WORKER_NAME}-${kind}`)
  }

  async stop(): Promise<void> {
    await this.miniflare.dispose()
  }
}
