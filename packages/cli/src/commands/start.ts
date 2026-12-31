import { readArgs, text, toggle } from "../args.ts"
import { needNode } from "../node-version.ts"
import type { Command } from "./command.ts"

const flags = {
  port: text("<number>", "The port. Default: 8790"),
  mode: text(
    "<none|embedded|api>",
    "Who keeps the rooms. Default: embedded, which is this folder",
  ),
  api: text(
    "<url>",
    "Where the handler of your app is mounted. Turns on api mode",
  ),
  agent: text(
    "<url|off>",
    "Who answers for the agents. Default: the example agent",
  ),
  exec: text(
    "<command>",
    "Run your app with the keys in its environment, and stop when it stops",
  ),
  fast: toggle(
    "Deliver the doc in 0.2 s and the conversation in 0.1 s, for tests",
  ),
  ephemeral: toggle("Keep everything in a temporary folder, deleted on exit"),
  reset: toggle("Delete the rooms first, and keep the keys"),
  verbose: toggle("Show the whole log, with the metrics"),
}

export const start: Command = {
  about: "Start a relay on this computer, with no account and no database",
  usage: "relay start [options]",
  flags,
  async run(args) {
    const { values } = readArgs(args, flags)
    needNode(process.versions.node)
    // Miniflare takes longer to load than the other commands take to run.
    const { runStart } = await import("../local/run.ts")
    return runStart(values)
  },
}
