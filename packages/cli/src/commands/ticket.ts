import { Relay, RelayError } from "@netunolabs/relay-server"
import { readArgs, text } from "../args.ts"
import { savedKeys } from "../local/keys.ts"
import { devTicketOf } from "../local/ticket.ts"
import { misuse } from "../problem.ts"
import type { Command } from "./command.ts"

const flags = {
  user: text("<id>", "Who enters. Default: dev"),
  name: text("<name>", "The name other people see. Default: the one in --user"),
  level: text("<read|write>", "What this person can do. Default: write"),
}

export const ticket: Command = {
  about: "Print a ticket for a room of this folder's `relay start`",
  usage: "relay ticket <room> [options]",
  flags,
  async run(args) {
    const { values, rest } = readArgs(args, flags, { most: 1 })
    const [room] = rest
    if (!room) throw misuse("missing room: npx @netunolabs/relay ticket <room>")
    const asked = { room, user: "dev", ...values }
    const issued = await devTicketOf(new Relay(savedKeys()), asked).catch(
      (e) => {
        throw e instanceof RelayError ? misuse(e.message) : e
      },
    )
    process.stdout.write(`${issued.ticket}\n`)
    if (process.stderr.isTTY)
      console.error(
        `Valid for one minute, for one connection to ${issued.url}/rooms/${encodeURIComponent(room)}`,
      )
    return 0
  },
}
