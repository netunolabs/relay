import {
  isMode,
  MODES,
  type Mode,
  type RelayConfig,
  type RoomLimits,
} from "../config.ts"
import { misuse } from "../problem.ts"

export interface StartFlags {
  port?: string
  mode?: string
  api?: string
  agent?: string
  exec?: string
  fast?: boolean
  ephemeral?: boolean
  reset?: boolean
  verbose?: boolean
}

export interface Settings {
  port: number
  url: string
  mode: Mode
  /** The handler of the app, in `api`. */
  api: URL | null
  /** Who answers for the agents in `embedded`. */
  agent: URL | "example" | null
  /** What the file has that does not apply here, so that its author is not surprised. */
  notice: string | null
  /** What the generator receives, with what is only for this computer already in it. */
  config: RelayConfig
}

/** The name is fixed: Miniflare keeps the rooms in a folder named after it, and a change hides them. */
export const WORKER_NAME = "realtime"
export const DEFAULT_PORT = 8790
/** `.invalid` is in no DNS: a request that got out would reach nobody. */
export const EXAMPLE = new URL("http://example-agent.invalid/relay")

const FAST: Partial<RoomLimits> = { docSyncMs: 200, conversationSyncMs: 100 }

export function portOf(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT
  const port = /^\d+$/.test(value) ? Number(value) : 0
  if (port < 1 || port > 65_535)
    throw misuse(`the port must be a number from 1 to 65535, not "${value}"`)
  return port
}

/** The same that the Worker accepts: it adds a path to the URL. */
export function addressOf(value: string, flag: string): URL {
  const url = URL.parse(value)
  const isBase =
    url && /^https?:$/.test(url.protocol) && !url.username && !url.password
  if (!isBase || url.search || url.hash)
    throw misuse(
      `--${flag} must be a whole URL, like http://localhost:3000/internal/relay, not "${value}"`,
    )
  url.pathname = url.pathname.replace(/\/+$/, "")
  return url
}

function modeOf({ mode, api }: StartFlags, file: RelayConfig | null): Mode {
  if (mode !== undefined && !isMode(mode))
    throw misuse(`--mode must be one of ${MODES.join(", ")}, not "${mode}"`)
  if (api === undefined) return mode ?? file?.upstream ?? "embedded"
  if (mode !== undefined && mode !== "api")
    throw misuse(`--api only works in api mode, and --mode is ${mode}`)
  return "api"
}

function apiOf({ api }: StartFlags, mode: Mode): URL | null {
  if (mode !== "api") return null
  if (api !== undefined) return addressOf(api, "api")
  // The URL in the file is the one the live relay calls, and it does not accept the keys from here.
  throw misuse(
    "api mode needs to know where your API is on this computer: --api http://localhost:3000/internal/relay. Without an API, use --mode embedded",
  )
}

function agentOf({ agent }: StartFlags, mode: Mode): Settings["agent"] {
  if (mode !== "embedded") {
    if (agent === undefined) return null
    const why = mode === "api" ? "in api mode, your API answers" : ""
    throw misuse(
      ["--agent only works in embedded mode", why].filter(Boolean).join(": "),
    )
  }
  if (agent === "off") return null
  return agent === undefined ? "example" : addressOf(agent, "agent")
}

/** The one in the file belongs to the live relay: it would get what is written here, with another secret. */
const noticeOf = (
  { agent }: StartFlags,
  mode: Mode,
  file: RelayConfig | null,
) =>
  mode === "embedded" && agent === undefined && file?.agentUrl
    ? "the agentUrl in netuno-relay.json is for the live relay, and does not apply here. For another agent: --agent <url>"
    : null

const textOf = (url: URL) => url.href.replace(/\/+$/, "")

/** Joins the command line, which wins, with `netuno-relay.json`, if there is one. */
export function settingsOf(
  flags: StartFlags,
  file: RelayConfig | null,
): Settings {
  const port = portOf(flags.port)
  const mode = modeOf(flags, file)
  const api = apiOf(flags, mode)
  const agent = agentOf(flags, mode)
  const url = `http://127.0.0.1:${port}`
  const { testRooms, kickIndex, archiveDays, metrics, admissions } = file ?? {}
  const limits = { ...file?.limits, ...(flags.fast ? FAST : {}) }
  const config: RelayConfig = {
    ...{ name: WORKER_NAME, url, upstream: mode },
    ...{ testRooms, kickIndex, metrics, admissions, limits },
    ...(mode === "embedded" ? { archiveDays } : {}),
    ...(api ? { callbackUrl: textOf(api) } : {}),
    ...(agent
      ? { agentUrl: textOf(agent === "example" ? EXAMPLE : agent) }
      : {}),
  }
  const notice = noticeOf(flags, mode, file)
  return { port, url, mode, api, agent, notice, config }
}
