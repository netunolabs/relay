import { readArgs, text } from "../args.ts"
import type { Command } from "./command.ts"

const flags = {
  email: text(
    "<email>",
    "Who gets them. Default: ALERT_EMAIL from the environment, or whoever gets them already",
  ),
}

export const alerts: Command = {
  about: "Create or update the two e-mail alerts of the live relay",
  usage: "relay alerts [options]",
  flags,
  async run(args) {
    const { values } = readArgs(args, flags)
    const { runAlerts } = await import("../cloud/alerts.ts")
    return runAlerts(values.email)
  },
}
