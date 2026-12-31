import { readArgs, toggle } from "../args.ts"
import { misuse } from "../problem.ts"
import type { Command } from "./command.ts"

const flags = {
  force: toggle(
    "With drop, remove the key that leaked, even with people inside",
  ),
  ci: toggle(
    "With show, print what your CI needs, instead of what your app's server needs",
  ),
}

export const keys: Command = {
  about:
    "Create the keys of the relay in the cloud, and guide you through a key swap",
  usage: "relay keys [add | drop <kid> | show]",
  flags,
  async run(args) {
    const { values, rest } = readArgs(args, flags, { most: 2 })
    const [what, kid] = rest
    if (kid !== undefined && what !== "drop")
      throw misuse(`unexpected argument "${kid}"`)
    if (values.force && what !== "drop")
      throw misuse("option --force only works with drop")
    if (values.ci && what !== "show")
      throw misuse("option --ci only works with show")
    const run = await import("../cloud/run-keys.ts")
    switch (what) {
      case undefined:
        return run.runKeys()
      case "add":
        return run.runAdd()
      case "show":
        return run.runShow(!!values.ci)
      case "drop":
        if (kid === undefined)
          throw misuse("missing kid: npx @netunolabs/relay keys drop <kid>")
        return run.runDrop(kid, !!values.force)
      default:
        throw misuse(`"${what}" is not add, drop or show`)
    }
  },
}
