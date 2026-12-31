import { readArgs, text, toggle } from "../args.ts"
import type { Command } from "./command.ts"

export const flags = {
  "dry-run": toggle(
    "Show the config and what would change, and deploy nothing",
  ),
  immediate: toggle("Restart every room now, for a key that leaked"),
  "no-smoke": toggle("Do not walk through a test room at the end"),
  tag: text(
    "<version>",
    "The name of this version in the logs. Default: one that never repeats",
  ),
}

export const deploy: Command = {
  about:
    "Deploy the relay of this folder to your Cloudflare account, and check it",
  usage: "relay deploy [options]",
  flags,
  async run(args) {
    const { values } = readArgs(args, flags)
    const { runDeploy } = await import("../cloud/deploy.ts")
    return runDeploy(values)
  },
}
