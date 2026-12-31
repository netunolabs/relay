import { readArgs, text } from "../args.ts"
import type { Command } from "./command.ts"

const flags = {
  tag: text(
    "<version>",
    "Wait for this version to be live before starting. It is the --tag of the deploy",
  ),
}

export const smoke: Command = {
  about: "Walk through a test room on the live relay",
  usage: "relay smoke [<url>] [options]",
  flags,
  async run(args) {
    const { values, rest } = readArgs(args, flags, { most: 1 })
    const { runSmoke } = await import("../cloud/smoke/run.ts")
    return runSmoke({ address: rest[0], tag: values.tag })
  },
}
