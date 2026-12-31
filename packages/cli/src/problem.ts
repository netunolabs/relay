/** What went wrong, for the person who ran the command. Printed without the stack. */
export class Problem extends Error {
  /** The exit code of the process. */
  readonly exit: number

  constructor(message: string, exit = 1) {
    super(message)
    this.exit = exit
  }
}

/** The command was typed wrong, and nothing ran. */
export const misuse = (message: string) => new Problem(message, 2)
