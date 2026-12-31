import { styleText } from "node:util"
import { PAGE } from "../inspect/protocol.ts"
import type { Folder } from "./folder.ts"
import { DEFAULT_PORT, type Settings, type StartFlags } from "./settings.ts"

const MODES = {
  none: "none: only presence and events, with no doc and no conversations",
  embedded: "embedded: the rooms are kept in this folder",
  api: "api: your API keeps the rooms",
}

function agentOf({ mode, api, agent }: Settings): string {
  if (mode === "none") return "none: this mode has no conversations"
  if (mode === "api") return `your API, at ${api}`
  if (agent === "example")
    return "the example agent, which answers to agent:<any>"
  return agent ? `${agent}` : "off"
}

const ticketLine = (url: string) =>
  `In the app: const ticket = devTicket("${url}")`

function nextOf({ mode, url, port }: Settings, flags: StartFlags): string[] {
  if (flags.exec) {
    // The URL is written in the app: on another port, it would enter the relay of another project.
    const isElsewhere = mode !== "api" && port !== DEFAULT_PORT
    return [...(isElsewhere ? [ticketLine(url)] : []), `Running: ${flags.exec}`]
  }
  if (mode === "api")
    return [
      flags.ephemeral
        ? 'The keys only reach your app\'s server through --exec "<command>", or without --ephemeral'
        : "The keys for your app's server: run npx @netunolabs/relay env in this folder",
    ]
  return [ticketLine(url), "            <RelayProvider ticket={ticket}>"]
}

/** What the person sees at the start: where it is, what it does and what comes next. */
export function welcome(
  settings: Settings,
  flags: StartFlags,
  { path }: Folder,
): string {
  const { url, mode, notice } = settings
  const rows = [
    ["mode", MODES[mode]],
    ["agent", agentOf(settings)],
    ["folder", flags.ephemeral ? `${path}, deleted on exit` : path],
    ["screen", `${url}${PAGE}`],
    ...(notice ? [["notice", notice]] : []),
  ]
  return [
    "",
    `  The relay is live at ${styleText("bold", url)}`,
    "",
    ...rows.map(([name = "", value]) => `  ${name.padEnd(8)}${value}`),
    "",
    ...nextOf(settings, flags).map((line) => `  ${line}`),
    "  Ctrl+C to stop",
    "",
    "",
  ].join("\n")
}
