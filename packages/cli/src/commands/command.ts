import type { Flags } from "../args.ts"

export interface Command {
  /** One sentence, for the list. */
  about: string
  usage: string
  flags: Flags
  /** Returns the exit code of the process. */
  run(args: string[]): Promise<number>
}
