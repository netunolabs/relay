import { readArgs, text, toggle } from "../args.ts"
import { portOf } from "../local/settings.ts"
import { misuse } from "../problem.ts"
import type { Command } from "./command.ts"

const CLOUD_PORT = 8792

const flags = {
  "no-open": toggle("Only print the URL, without opening the browser"),
  prod: toggle("The live relay, read-only"),
  content: toggle(
    "With --prod, show the doc and the conversations too, which wakes the room",
  ),
  port: text(
    "<number>",
    `With --prod, the port of the screen. Default: ${CLOUD_PORT}`,
  ),
}

export const inspect: Command = {
  about:
    "Open the screen of this folder's `relay start`, or the one of the live relay",
  usage: "relay inspect [options]",
  flags,
  async run(args) {
    const { values } = readArgs(args, flags)
    const { prod = false, content = false, port } = values
    const isQuiet = values["no-open"] ?? false
    if (!prod && (content || port !== undefined))
      throw misuse(
        `option --${content ? "content" : "port"} only works with --prod`,
      )
    const { inspectCloud, inspectLocal } = await import("../inspect/open.ts")
    if (!prod) return inspectLocal({ isQuiet })
    const at = port === undefined ? CLOUD_PORT : portOf(port)
    return inspectCloud({ isQuiet, content, port: at })
  },
}
