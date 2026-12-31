import manifest from "../package.json" with { type: "json" }
import { helpOf, listOf } from "./args.ts"
import { alerts } from "./commands/alerts.ts"
import { chaos } from "./commands/chaos.ts"
import type { Command } from "./commands/command.ts"
import { deploy } from "./commands/deploy.ts"
import { env } from "./commands/env.ts"
import { inspect } from "./commands/inspect.ts"
import { keys } from "./commands/keys.ts"
import { smoke } from "./commands/smoke.ts"
import { start } from "./commands/start.ts"
import { stats } from "./commands/stats.ts"
import { ticket } from "./commands/ticket.ts"
import { ConfigError } from "./config.ts"
import { misuse, Problem } from "./problem.ts"

const COMMANDS: Record<string, Command> = {
  ...{ start, inspect, chaos, ticket, env },
  ...{ keys, deploy, smoke, stats, alerts },
}

const HELP = [
  "Netuno Relay: realtime rooms on your computer and on your Cloudflare account.",
  "",
  "Usage: relay <command> [options]",
  "",
  "Commands:",
  listOf(Object.entries(COMMANDS).map(([name, { about }]) => [name, about])),
  "",
  "For the options of a command: npx @netunolabs/relay <command> --help",
].join("\n")

const isVersion = (arg: string) => arg === "--version" || arg === "-v"
const isHelp = (arg: string | undefined) => arg === "--help" || arg === "-h"

async function run(args: string[]): Promise<number> {
  const [name, ...rest] = args
  if (name === undefined || isHelp(name)) {
    process.stdout.write(`${HELP}\n`)
    return 0
  }
  if (isVersion(name)) {
    process.stdout.write(`${manifest.version}\n`)
    return 0
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
  if (!command)
    throw misuse(
      `unknown command "${name}". Available: ${Object.keys(COMMANDS).join(", ")}`,
    )
  if (rest.some(isHelp)) {
    const { about, usage, flags } = command
    process.stdout.write(`${helpOf(about, usage, flags)}\n`)
    return 0
  }
  return command.run(rest)
}

/** Runs a command and returns the exit code of the process. */
export async function main(args: string[]): Promise<number> {
  try {
    return await run(args)
  } catch (e) {
    const isKnown = e instanceof Problem || e instanceof ConfigError
    console.error(isKnown ? `relay: ${e.message}` : e)
    const exit = e instanceof Problem ? e.exit : 1
    const [name = ""] = args
    const command = Object.hasOwn(COMMANDS, name) ? `${name} ` : ""
    if (exit === 2) console.error(`See: npx @netunolabs/relay ${command}--help`)
    return exit
  }
}
