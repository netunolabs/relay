const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const
/** `npx` and `npm run` pass on the Ctrl+C that the terminal already delivered: one press arrives twice. */
const SAME_PRESS_MS = 300

/** The first signal asks to close. The second one exits now, and waits for nothing. */
export class Stop {
  /** The signal, when it comes. */
  readonly asked: Promise<NodeJS.Signals>
  isAsked = false
  private readonly listeners: (() => void)[] = []

  constructor() {
    const { promise, resolve } = Promise.withResolvers<NodeJS.Signals>()
    this.asked = promise
    let first = 0
    for (const name of SIGNALS) {
      const hear = () => {
        if (this.isAsked) {
          if (performance.now() - first > SAME_PRESS_MS) process.exit(130)
          return
        }
        first = performance.now()
        this.isAsked = true
        resolve(name)
      }
      process.on(name, hear)
      this.listeners.push(() => process.off(name, hear))
    }
  }

  /** Gives the signals back to Node. */
  forget() {
    for (const off of this.listeners) off()
  }
}
