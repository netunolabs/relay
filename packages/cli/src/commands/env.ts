import { readArgs } from "../args.ts"
import { envOf, savedKeys } from "../local/keys.ts"
import type { Command } from "./command.ts"

export const env: Command = {
  about:
    "Print the keys of this folder, for the .env.local of your app's server",
  usage: "relay env >> .env.local",
  flags: {},
  async run(args) {
    readArgs(args, env.flags)
    for (const [name, value] of Object.entries(envOf(savedKeys())))
      process.stdout.write(`${name}='${value}'\n`)
    return 0
  },
}
