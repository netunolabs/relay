import { readArgs, text } from "../args.ts"
import { misuse } from "../problem.ts"
import type { Command } from "./command.ts"

const HOUR = 60

const flags = {
  wait: text(
    "<version>",
    "Only wait for the metric and the log of this version",
  ),
}

function minutesOf(asked: string): number {
  const minutes = Number(asked)
  if (Number.isInteger(minutes) && minutes > 0) return minutes
  throw misuse(`"${asked}" is not a number of minutes`)
}

export const stats: Command = {
  about: "Show the metrics and the logs of the last minutes of the live relay",
  usage: "relay stats [<minutes>] [--wait <version>]",
  flags,
  async run(args) {
    const { values, rest } = readArgs(args, flags, { most: 1 })
    const [asked] = rest
    const minutes = asked === undefined ? HOUR : minutesOf(asked)
    const { showStats, waitFor } = await import("../cloud/stats.ts")
    return values.wait ? waitFor(values.wait, minutes) : showStats(minutes)
  },
}
